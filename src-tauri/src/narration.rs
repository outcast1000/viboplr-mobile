//! "Tell me about this song": what the playback service says over the music
//! (`Narrator.kt`). Mobile's own.
//!
//! The service calls this over JNI, not the plugins: they run in the webview,
//! which Android pauses with the screen off, and that is when it is asked
//! for. So the core asks Genius and Last.fm itself, and falls back to what the
//! plugins already saved in the information store.
//!
//! Genius is asked through its official API (api.genius.com) with a client
//! access token compiled in as `GENIUS_ACCESS_TOKEN`; a build without one goes
//! to Last.fm only. Not the website's own endpoints the desktop's Genius
//! plugin reads: they turn away what isn't a browser. Last.fm uses the bundled
//! plugin's key.
//!
//! The song's own story first (Genius, then Last.fm), then its album's, then
//! its artist's. Nothing found, or nobody in reach, is said aloud: the user
//! isn't looking.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::db::{loose_title_key, Database};

#[cfg_attr(test, allow(dead_code))]
const API: &str = "https://ws.audioscrobbler.com/2.0/";
#[cfg_attr(test, allow(dead_code))]
const GENIUS_API: &str = "https://api.genius.com";
#[cfg_attr(test, allow(dead_code))]
const GENIUS_TOKEN: Option<&str> = option_env!("GENIUS_ACCESS_TOKEN");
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
    /// The song, by Genius; the rest are Last.fm's.
    Genius,
    Song,
    Album,
    Artist,
}

/// Why a service gave no answer.
#[derive(Debug, Clone, PartialEq)]
struct Failure {
    why: String,
    /// Nobody was reached (no network, a timeout): asking another service
    /// would only make the user wait as long again.
    unreachable: bool,
}

impl<T: Into<String>> From<T> for Failure {
    fn from(why: T) -> Self {
        Failure { why: why.into(), unreachable: false }
    }
}

#[cfg_attr(test, allow(dead_code))]
fn request_failure(e: reqwest::Error) -> Failure {
    Failure { unreachable: e.is_connect() || e.is_timeout(), why: e.without_url().to_string() }
}

/// Asks Last.fm `(method, parameters)` or Genius `(path, parameters)`; `None`
/// when it doesn't know the name.
type Ask<'a> = &'a dyn Fn(&str, &[(&str, &str)]) -> Result<Option<Value>, Failure>;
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

/// The title without the notes at its end ("(feat. X) [2011 Remaster]",
/// "- Live"): the story is kept on the plain title.
fn plain_title(title: &str) -> &str {
    static NOTE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(\s*[(\[][^()\[\]]*\b(remaster(ed)?|version|edit|mix|live|feat|ft|mono|stereo|bonus)\b[^()\[\]]*[)\]]|\s+-\s+[^-]*\b(remaster(ed)?|version|edit|mix|live|mono|stereo)\b[^-]*)$").unwrap()
    });
    let mut title = title.trim();
    while let Some(m) = NOTE.find(title).filter(|m| m.start() > 0) {
        title = &title[..m.start()];
    }
    title
}

/// Last.fm's text as it can be read aloud: no links, web addresses, tags,
/// licence line or footnote marks.
fn clean_text(raw: &str) -> String {
    static TAIL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)(<a [^>]*>\s*read more( on last\.fm)?.*|user-contributed text is available.*)$").unwrap());
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]+>|\[\d+\]|https?://\S+").unwrap());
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

/// The text worth saying in a `{content, summary}` (Last.fm), `{full,
/// summary}` (saved) or `{plain}` (Genius; "?" when it has none) block.
fn story_in(block: &Value) -> Option<String> {
    ["content", "full", "summary", "plain"]
        .iter()
        .filter_map(|k| block[*k].as_str())
        .map(|raw| opening(&clean_text(raw)))
        .find(|s| s.chars().any(char::is_alphanumeric))
}

/// The library's loose title key, with letters some spell as two ("Ænema").
fn name_key(s: &str) -> String {
    loose_title_key(&s.to_lowercase().replace('æ', "ae").replace('œ', "oe").replace('ø', "o").replace('ß', "ss"))
}

/// A title or album as one says it: without "(2017 Remaster)" or "(Deluxe
/// Edition)" at its end. A note that says anything more stays: "(Live / 2007
/// Remaster)" is another recording.
fn spoken(name: &str) -> &str {
    static NOTE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:\s*[(\[]([^()\[\]]*)[)\]]|\s+[-–—]\s+([^-–—]*))$").unwrap());
    let edition_only = |note: &str| {
        let note = note.to_lowercase();
        let mut words = note.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).peekable();
        let named = ["remaster", "edition", "deluxe", "explicit"].iter().any(|w| note.contains(w));
        named
            && words.all(|w| {
                w.starts_with(|c: char| c.is_ascii_digit())
                    || matches!(
                        w,
                        "remaster" | "remastered" | "edition" | "deluxe" | "explicit" | "version" | "digital" | "digitally" | "original"
                            | "album" | "anniversary" | "expanded" | "special" | "limited" | "super" | "the"
                    )
            })
    };
    let mut name = name.trim();
    while let Some(c) = NOTE.captures(name) {
        let start = c.get(0).map_or(0, |m| m.start());
        if start == 0 || !edition_only(c.get(1).or(c.get(2)).map_or("", |m| m.as_str())) {
            break;
        }
        name = &name[..start];
    }
    name
}

/// Are these the same act? One credit names more people than the other
/// ("Portishead" / "Portishead & Friends"), adds the Latin spelling
/// ("Τρύπες (Trypes)") or leaves out "The".
fn same_artist(a: &str, b: &str) -> bool {
    static BETWEEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)[,;&()/•·]|\b(?:feat|ft|featuring|and|with|vs)\b\.?|\s+[x×]\s+").unwrap());
    let names = |s: &str| -> Vec<String> {
        std::iter::once(s)
            .chain(BETWEEN.split(s))
            .map(|n| {
                let n = n.trim().to_lowercase();
                name_key(n.strip_prefix("the ").unwrap_or(&n))
            })
            .filter(|k| !k.is_empty())
            .collect()
    };
    let b = names(b);
    names(a).iter().any(|n| b.contains(n))
}

/// This song among Genius's search hits: its id, and whether it is the same
/// recording (not the studio version of a live one, or the reverse). A hit must match in title
/// and artist: a search always answers something, and another song's story is
/// worse than none.
fn genius_hit(answer: &Value, title: &str, artist: &str) -> Option<(i64, bool)> {
    static NOTE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*\([^()]*\)\s*$").unwrap());
    let hits: Vec<(&str, i64)> = answer["response"]["hits"]
        .as_array()?
        .iter()
        .filter(|h| h["type"] == "song")
        .map(|h| &h["result"])
        .filter(|r| {
            [&r["artist_names"], &r["primary_artist"]["name"]].iter().any(|n| n.as_str().is_some_and(|n| same_artist(artist, n)))
        })
        .filter_map(|r| Some((r["title"].as_str()?, r["id"].as_i64()?)))
        .collect();
    let wanted = [name_key(title), name_key(plain_title(title))];
    let is = |t: &str| {
        let key = name_key(t);
        !key.is_empty() && wanted.contains(&key)
    };
    // The title as it is before one with a note after it: a Latin spelling
    // ("Γιορτή (Giorti)"), or another take of the song.
    let hit = hits.iter().find(|(t, _)| is(t)).or_else(|| hits.iter().find(|(t, _)| is(&NOTE.replace(t, ""))));
    hit.map(|(t, id)| (*id, name_key(t) == wanted[0]))
}

/// What Genius knows of the song.
#[derive(Default)]
struct Genius {
    story: Option<String>,
    /// Its album, when the hit is this very recording.
    album: Option<String>,
}

fn genius_story(song: &Song, artist: &str, ask: Ask) -> Result<Genius, Failure> {
    let query = format!("{} {artist}", plain_title(&song.title));
    let Some(found) = ask("search", &[("q", &query)])? else { return Ok(Genius::default()) };
    let Some((id, same_recording)) = genius_hit(&found, &song.title, artist) else { return Ok(Genius::default()) };
    let Some(answer) = ask(&format!("songs/{id}"), &[("text_format", "plain")])? else { return Ok(Genius::default()) };
    let about = &answer["response"]["song"];
    Ok(Genius {
        // What is said, and all of it: a text in another language can quote an
        // English line.
        story: story_in(&about["description"])
            .filter(|s| can_be_said(s) && can_be_said(&clean_text(about["description"]["plain"].as_str().unwrap_or("")))),
        album: filled(about["album"]["name"].as_str()).filter(|_| same_recording),
    })
}

/// Genius's users write in any language; the voices speak English and Greek.
/// English is told by its commonest words that other languages don't share.
fn can_be_said(text: &str) -> bool {
    let letters = text.chars().filter(|c| c.is_alphabetic()).count();
    let greek = text.chars().filter(|c| matches!(c, '\u{370}'..='\u{3ff}' | '\u{1f00}'..='\u{1fff}')).count();
    if greek * 2 > letters {
        return true;
    }
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !c.is_alphanumeric()).filter(|w| w.contains(char::is_alphabetic)).collect();
    let english = words
        .iter()
        .filter(|w| {
            matches!(
                **w,
                "the" | "of" | "and" | "this" | "that" | "by" | "from" | "with" | "for" | "it" | "its" | "is" | "were" | "has" | "to"
                    | "which" | "their" | "his" | "she" | "they" | "about" | "track" | "released" | "written" | "recorded"
            )
        })
        .count();
    english > 0 && english * 10 >= words.len()
}

/// The song's story. `song.album` is filled in when unknown. The error is why
/// Genius (`None`: this build has no token) or Last.fm couldn't be asked; a
/// story may still be there.
fn find_story(song: &mut Song, genius: Option<Ask>, ask: Ask, saved: Saved) -> (Option<(About, String)>, Option<String>) {
    let Some(artist) = song.artist.clone() else { return (None, None) };
    let mut known = Genius::default();
    let mut genius_failed = None;
    if let Some(genius) = genius {
        match genius_story(song, &artist, genius) {
            Ok(k) => known = k,
            Err(e) => genius_failed = Some(e),
        }
    }
    let (story, lastfm_failed) = match known.story {
        Some(s) => (Some((About::Genius, s)), None),
        None => lastfm_story(song, &artist, ask, saved, !genius_failed.as_ref().is_some_and(|e| e.unreachable)),
    };
    // After Last.fm, which knows albums by its own spelling.
    if song.album.is_none() {
        song.album = known.album;
    }
    let failed: Vec<String> = [("Genius", genius_failed), ("Last.fm", lastfm_failed)]
        .into_iter()
        .filter_map(|(who, e)| e.map(|e| format!("{who}: {}", e.why)))
        .collect();
    (story, (!failed.is_empty()).then(|| failed.join("; ")))
}

/// `reachable`: false when there is no point in asking, only in what is saved.
fn lastfm_story(song: &mut Song, artist: &str, ask: Ask, saved: Saved, reachable: bool) -> (Option<(About, String)>, Option<Failure>) {
    // The first failure ends the asking: the next call would wait as long.
    let mut failed: Option<Failure> = None;
    let mut ask = |method: &str, params: &[(&str, &str)]| -> Option<Value> {
        if failed.is_some() || !reachable {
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
        let Some(answer) = ask("track.getInfo", &[("artist", artist), ("track", name)]) else { continue };
        // The studio album isn't where a live take is from.
        if song.album.is_none() && name_key(name) == name_key(&title) {
            song.album = filled(answer["track"]["album"]["title"].as_str());
        }
        if let Some(s) = story_in(&answer["track"]["wiki"]) {
            return (Some((About::Song, s)), failed);
        }
    }
    if let Some(album) = song.album.clone() {
        let story = kept("album_wiki", format!("album:{artist}:{album}"))
            .or_else(|| ask("album.getInfo", &[("artist", artist), ("album", &album)]).and_then(|a| story_in(&a["album"]["wiki"])));
        if let Some(s) = story {
            return (Some((About::Album, s)), failed);
        }
    }
    let story = kept("artist_bio", format!("artist:{artist}"))
        .or_else(|| ask("artist.getInfo", &[("artist", artist)]).and_then(|a| story_in(&a["artist"]["bio"])));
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
    /// Genius or Last.fm couldn't be asked.
    failed: bool,
}

/// "This is Roads, by Portishead, from the 1994 album Dummy."
fn name_line(song: &Song) -> String {
    let title = spoken(&song.title);
    let mut s = format!("This is {title}");
    if let Some(artist) = &song.artist {
        s += &format!(", by {artist}");
    }
    if let Some(album) = song.album.as_deref().map(spoken) {
        let year = song.year.map(|y| format!("{y} ")).unwrap_or_default();
        if name_key(album) == name_key(title) {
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
        Some((About::Genius, text)) => format!("Genius says: {text}"),
        Some((About::Song, text)) => format!("Last.fm says: {text}"),
        Some((About::Album, text)) => format!("About the album, Last.fm says: {text}"),
        Some((About::Artist, text)) => format!("About the artist, Last.fm says: {text}"),
        None if failed => "I couldn't get anything more about it.".to_string(),
        None if song.artist.is_none() => "I can't look it up without the artist's name.".to_string(),
        None => "I found nothing more about it.".to_string(),
    };
    Told { speech: format!("{brief} {rest}"), brief: Some(brief), story: story.is_some(), failed }
}

#[cfg_attr(test, allow(dead_code))]
fn client() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: LazyLock<Result<reqwest::blocking::Client, String>> = LazyLock::new(|| {
        reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(8))
            .user_agent("vibo-mobile")
            .build()
            .map_err(|e| e.to_string())
    });
    CLIENT.as_ref().map_err(Clone::clone)
}

#[cfg_attr(test, allow(dead_code))]
fn genius_token() -> Option<&'static str> {
    GENIUS_TOKEN.map(str::trim).filter(|t| !t.is_empty())
}

/// One call to Genius's API. The token goes in a header: never logged.
#[cfg_attr(test, allow(dead_code))]
fn ask_genius(path: &str, params: &[(&str, &str)]) -> Result<Option<Value>, Failure> {
    let token = genius_token().ok_or("this build has no Genius token")?;
    let query: Vec<String> = params.iter().map(|(k, v)| format!("{k}={}", urlencoding::encode(v))).collect();
    let url = format!("{GENIUS_API}/{path}?{}", query.join("&"));
    let answer = client()?.get(url).bearer_auth(token).send().map_err(request_failure)?;
    match answer.status().as_u16() {
        200 => answer.json().map(Some).map_err(request_failure),
        404 => Ok(None),
        status => Err(format!("HTTP {status}").into()),
    }
}

#[cfg_attr(test, allow(dead_code))]
/// One Last.fm call. The URL carries the API key: never logged.
fn ask_lastfm(method: &str, params: &[(&str, &str)]) -> Result<Option<Value>, Failure> {
    let key = crate::plugins::plugin_getenv("LASTFM_API_KEY".into())?.ok_or("this build has no Last.fm key")?;
    let mut url = format!("{API}?format=json&autocorrect=1&method={method}&api_key={}", urlencoding::encode(&key));
    for (k, v) in params {
        url += &format!("&{k}={}", urlencoding::encode(v));
    }
    let answer = client()?.get(url).send().map_err(request_failure)?;
    let status = answer.status();
    let body: Value = answer.json().map_err(|e| format!("HTTP {status}: {}", e.without_url()))?;
    read_answer(body)
}

/// Last.fm says "no such song" as error 6; any other error is a failure.
fn read_answer(body: Value) -> Result<Option<Value>, Failure> {
    match body["error"].as_i64() {
        None => Ok(Some(body)),
        Some(6) => Ok(None),
        Some(code) => Err(format!("Last.fm error {code}: {}", body["message"].as_str().unwrap_or("no reason given")).into()),
    }
}

#[cfg_attr(test, allow(dead_code))]
/// What to say about the song playing. `station` is set for live radio, where
/// `title` is what the station says is on the air ("" when it says nothing).
/// Never fails: what went wrong is part of what is said (and logged).
pub fn tell(db: &Database, title: &str, artist: Option<&str>, album: Option<&str>, station: Option<&str>) -> Told {
    let genius: Option<Ask> = if genius_token().is_some() { Some(&ask_genius) } else { None };
    tell_with(db, title, artist, album, station, genius, &ask_lastfm)
}

fn tell_with(db: &Database, title: &str, artist: Option<&str>, album: Option<&str>, station: Option<&str>, genius: Option<Ask>, ask: Ask) -> Told {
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
    let (story, failed) = find_story(&mut song, genius, ask, &saved);
    if let Some(e) = &failed {
        log::error!("narration: asking about \"{}\" failed: {e}", song.title);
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
    fn edition_notes_are_not_read_out() {
        assert_eq!(spoken("Hello Nasty (Remastered Edition) (Deluxe Edition/Remastered)"), "Hello Nasty");
        assert_eq!(spoken("Heroes - 2017 Remaster"), "Heroes");
        assert_eq!(spoken("Roads (Live)"), "Roads (Live)");
        assert_eq!(spoken("Roads (Live / 2007 Remaster)"), "Roads (Live / 2007 Remaster)");
        assert_eq!(spoken("Dr. Lee, PhD (Dub Mix/Remastered 2009)"), "Dr. Lee, PhD (Dub Mix/Remastered 2009)");
        assert_eq!(spoken("(Deluxe)"), "(Deluxe)");
        let mut s = song("Heroes (2017 Remaster)", "David Bowie", Some("“Heroes” [2017 Remaster]"));
        s.year = Some(1977);
        assert_eq!(name_line(&s), "This is Heroes, by David Bowie, from the 1977 album of the same name.");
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
        let (story, failed) = find_story(&mut s, None, &ask, &nothing_saved);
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
        let (story, _) = find_story(&mut s, None, &ask, &nothing_saved);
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
            Err(Failure { why: "no route to host".into(), unreachable: true })
        };
        let saved = |t: &str, k: &str| (t == "artist_bio" && k == "artist:Portishead").then(|| json!({"summary": "A band from Bristol."}).to_string());
        let mut s = song("Roads (Live)", "Portishead", Some("Dummy"));
        let (story, failed) = find_story(&mut s, None, &ask, &saved);
        assert_eq!(*calls.borrow(), 1);
        assert!(failed.is_some());
        assert_eq!(story, Some((About::Artist, "A band from Bristol.".into())));
        let (none, failed) = find_story(&mut s, None, &ask, &nothing_saved);
        let told = script(&s, none.as_ref(), failed.is_some());
        assert!(told.failed && !told.story && told.speech.ends_with("I couldn't get anything more about it."));
    }

    fn hit(id: i64, title: &str, artist: &str) -> Value {
        json!({"type": "song", "result": {"id": id, "title": title, "artist_names": artist, "primary_artist": {"name": artist}}})
    }

    #[test]
    fn a_genius_hit_must_be_the_song_by_the_artist() {
        let found = |hits: Vec<Value>, title: &str, artist: &str| genius_hit(&json!({"response": {"hits": hits}}), title, artist);
        let hits = vec![
            hit(1, "Roads", "Genius English Translations"),
            hit(2, "Glory Box", "Portishead"),
            hit(3, "Roads (Live)", "Portishead"),
            hit(4, "Roads", "Portishead"),
        ];
        assert_eq!(found(hits.clone(), "Roads (2008 Remaster)", "Portishead"), Some((4, true)));
        assert_eq!(found(hits[..3].to_vec(), "Roads", "Portishead"), Some((3, false)));
        assert_eq!(found(hits[..2].to_vec(), "Roads", "Portishead"), None);
        assert_eq!(found(vec![hit(5, "Γιορτή (Giorti)", "Τρύπες (Trypes)")], "Γιορτη", "Τρύπες"), Some((5, false)));
        assert_eq!(found(vec![hit(6, "Revolver", "Mark Lanegan")], "Revolver", "Isobel Campbell & Mark Lanegan"), Some((6, true)));
        assert_eq!(found(vec![hit(7, "Run", "Fairuz")], "Run", "Air"), None);
        // Every note goes, not only the last.
        assert_eq!(found(vec![hit(9, "Crazy in Love", "Beyoncé (Ft. JAY-Z)")], "Crazy in Love (feat. Jay-Z) [2011 Remaster]", "Beyoncé"), Some((9, false)));
        assert_eq!(found(hits[3..].to_vec(), "Roads (Live)", "Portishead"), Some((4, false)));
        assert_eq!(found(vec![], "Run", "Air"), None);
        assert_eq!(found(vec![hit(8, "Ænema", "Tool")], "Aenema", "Tool"), Some((8, true)));
    }

    #[test]
    fn one_act_is_credited_in_many_ways() {
        for (ours, theirs) in [
            ("Isobel Campbell • Mark Lanegan", "Isobel Campbell & Mark Lanegan"),
            ("Mark Lanegan; Isobel Campbell", "Isobel Campbell"),
            ("Loud Luxury x Brando", "Loud Luxury (Ft. Brando)"),
            ("Run-DMC vs. Jason Nevins", "Run–DMC"),
            ("Smashing Pumpkins", "The Smashing Pumpkins"),
            ("The The", "The The"),
        ] {
            assert!(same_artist(ours, theirs), "{ours} / {theirs}");
        }
        assert!(!same_artist("Malcolm X", "Malcolm"));
        assert!(!same_artist("The Who", "The The"));
    }

    #[test]
    fn only_what_the_voices_can_say_is_said() {
        for ok in ["“Big Long Now” was recorded in December 1988 to January 1989 during the Bleach sessions.", "Το τραγούδι γράφτηκε στη Θεσσαλονίκη.", "“Dr. Lee, PhD” is track 21 on Beastie Boys’ 5th (full-length) studio album, Hello Nasty, released 7.14.1998."] {
            assert!(can_be_said(ok), "{ok}");
        }
        for no in [
            "Cette chanson parle de la solitude et de la mort dans une grande ville.",
            "“La vie en rose” est une chanson d'Édith Piaf, sortie en mai 1945.",
            "Nenas Anti-Kriegs-Hymne „99 Luftballons“ wurde 1983 zu Zeiten des Kalten Krieges geschrieben.",
            "Der Text handelt von einer Frau, an der niemand vorbeikam, und was mit ihr geschah.",
            "Dieser Song handelt von der Einsamkeit in einer großen Stadt.",
            "Esta canción habla de la soledad en una gran ciudad.",
            "Эта песня о любви и одиночестве.",
        ] {
            assert!(!can_be_said(no), "{no}");
        }
        assert_eq!(clean_text("https://images.genius.com/a.jpg It was <b>loud</b>."), "It was loud.");
    }

    #[test]
    fn a_live_take_is_not_from_the_studio_album() {
        let genius = |path: &str, _: &[(&str, &str)]| -> Result<Option<Value>, Failure> {
            Ok(Some(match path {
                "search" => json!({"response": {"hits": [hit(4, "Roads", "Portishead")]}}),
                _ => json!({"response": {"song": {"album": {"name": "Dummy (Genius)"}, "description": {"plain": "?"}}}}),
            }))
        };
        let lastfm = |m: &str, p: &[(&str, &str)]| {
            Ok(match m {
                "track.getInfo" if p[1].1 == "Roads" => Some(json!({"track": {"album": {"title": "Dummy"}}})),
                "album.getInfo" => {
                    assert_eq!(p[1].1, "Dummy", "Last.fm is asked by its own spelling");
                    Some(json!({"album": {"wiki": {"summary": "Their first."}}}))
                }
                _ => None,
            })
        };
        let mut live = song("Roads (Live)", "Portishead", None);
        assert_eq!(find_story(&mut live, Some(&genius), &lastfm, &nothing_saved).0, None);
        assert_eq!(live.album, None);
        let mut studio = song("Roads", "Portishead", None);
        assert_eq!(find_story(&mut studio, Some(&genius), &lastfm, &nothing_saved).0, Some((About::Album, "Their first.".into())));
        assert_eq!(studio.album.as_deref(), Some("Dummy"));
    }

    #[test]
    fn with_nobody_in_reach_only_one_service_is_waited_for() {
        let down = |_: &str, _: &[(&str, &str)]| Err(Failure { why: "timed out".into(), unreachable: true });
        let lastfm = |_: &str, _: &[(&str, &str)]| -> Result<Option<Value>, Failure> { panic!("Last.fm was asked too") };
        let saved = |t: &str, _: &str| (t == "artist_bio").then(|| json!({"summary": "A band from Bristol."}).to_string());
        let (story, failed) = find_story(&mut song("Roads", "Portishead", None), Some(&down), &lastfm, &saved);
        assert_eq!(story, Some((About::Artist, "A band from Bristol.".into())));
        assert_eq!(failed.as_deref(), Some("Genius: timed out"));
    }

    #[test]
    fn genius_tells_first_and_lastfm_when_it_has_nothing() {
        let genius = |description: &'static str| {
            move |path: &str, _: &[(&str, &str)]| -> Result<Option<Value>, Failure> {
                Ok(Some(match path {
                    "search" => json!({"response": {"hits": [hit(4, "Roads", "Portishead")]}}),
                    "songs/4" => json!({"response": {"song": {"album": {"name": "Dummy"}, "description": {"plain": description}}}}),
                    other => panic!("asked for {other}"),
                }))
            }
        };
        let lastfm = |_: &str, _: &[(&str, &str)]| Ok(Some(json!({"track": {"wiki": {"summary": "By Last.fm."}}})));
        let mut s = song("Roads", "Portishead", None);
        let (story, failed) = find_story(&mut s, Some(&genius("It was written in Bristol.\n\nMore.")), &lastfm, &nothing_saved);
        let told = script(&s, story.as_ref(), failed.is_some());
        assert_eq!(told.speech, "This is Roads, by Portishead, from the album Dummy. Genius says: It was written in Bristol. More.");
        // "?" is Genius's empty description.
        let (story, _) = find_story(&mut s, Some(&genius("?")), &lastfm, &nothing_saved);
        assert_eq!(story, Some((About::Song, "By Last.fm.".into())));
        // Genius out of reach: Last.fm still tells, and the failure is logged.
        let down = |_: &str, _: &[(&str, &str)]| Err("HTTP 429".into());
        let (story, failed) = find_story(&mut s, Some(&down), &lastfm, &nothing_saved);
        assert_eq!(story, Some((About::Song, "By Last.fm.".into())));
        assert_eq!(failed.as_deref(), Some("Genius: HTTP 429"));
    }

    /// What Genius really says, by ear: needs the network and a build with
    /// `GENIUS_ACCESS_TOKEN`. `cargo test --lib genius_live -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn genius_live() {
        assert!(genius_token().is_some(), "build with GENIUS_ACCESS_TOKEN");
        let nobody = |_: &str, _: &[(&str, &str)]| Ok(None);
        for (title, artist) in [
            ("Roads", "Portishead"),
            ("Heroes (2017 Remaster)", "David Bowie"),
            ("Aenema", "Tool"),
            ("Big Long Now", "Nirvana"),
            ("Somebody to Shove", "Soul Asylum"),
            ("\"Dr. Lee, PhD\" (Dub Mix/Remastered 2009)", "Beastie Boys"),
            ("La Vie en rose", "Edith Piaf"),
            ("99 Luftballons", "Nena"),
            ("Despacito", "Luis Fonsi"),
            ("Crazy in Love (feat. Jay-Z) [2011 Remaster]", "Beyoncé"),
            ("Bullet with Butterfly Wings", "Smashing Pumpkins"),
            ("Black Mountain", "Isobel Campbell & Mark Lanegan"),
            ("Χτυπάω κάρτα στην αγκαλιά σου", "Τζίμης Πανούσης"),
            ("Γιορτή", "Τρύπες"),
            ("Δημοσθένους Λέξις", "Διονύσης Σαββόπουλος"),
        ] {
            let mut s = song(title, artist, None);
            let (story, failed) = find_story(&mut s, Some(&ask_genius), &nobody, &nothing_saved);
            assert_eq!(failed, None);
            println!("- {}\n", script(&s, story.as_ref(), false).speech);
        }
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
        let jingle = tell_with(&db, "", None, None, Some("Groove Salad"), None, &unknown);
        assert_eq!(jingle.brief, None);
        assert_eq!(jingle.speech, "The station doesn't say which song this is.");
        assert_eq!(
            tell_with(&db, "Dummy", Some("Portishead"), Some("Dummy"), None, None, &unknown).speech,
            "This is Dummy, by Portishead, from the album of the same name. I found nothing more about it."
        );
        assert_eq!(tell_with(&db, "Intro", None, None, None, None, &unknown).speech, "This is Intro. I can't look it up without the artist's name.");
    }
}
