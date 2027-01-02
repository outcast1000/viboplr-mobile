//! A station added by its address: a stream, or a `.pls` / `.m3u` playlist
//! file naming one.

use std::io::Read;

use super::store::MAX_FORMER_URLS;
use super::{directory, is_http, station_file, Station};

/// A .pls / .m3u is a list of addresses, not audio (.m3u8 is a stream).
pub fn is_playlist_url(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or("").to_lowercase();
    path.ends_with(".pls") || path.ends_with(".m3u")
}

/// The first stream address in a .pls or .m3u file.
pub fn first_stream_url(text: &str) -> Option<String> {
    text.lines().map(str::trim).find_map(|line| {
        let line = strip_file_key(line);
        is_http(line).then(|| line.to_string())
    })
}

/// "File1=http://…" → "http://…".
fn strip_file_key(line: &str) -> &str {
    let lower = line.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("file") {
        let digits = rest.chars().take_while(char::is_ascii_digit).count();
        let after = &rest[digits..];
        if digits > 0 && after.trim_start().starts_with('=') {
            let skip = line.len() - after.trim_start().len() + 1;
            return line[skip..].trim();
        }
    }
    line
}

/// A name for a station of the user's own: its host, without "www.".
pub fn host_name(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let host = rest.split(['/', ':', '?', '#']).next().unwrap_or(rest);
    if host.is_empty() {
        return url.to_string();
    }
    host.strip_prefix("www.").or_else(|| host.strip_prefix("WWW.")).unwrap_or(host).to_string()
}

/// Whether what a server sends is the audio itself: some streams' addresses
/// end like a playlist file's.
fn is_audio(content_type: &str) -> bool {
    let t = content_type.trim().to_ascii_lowercase();
    let list = ["mpegurl", "scpls", "pls", "m3u"].iter().any(|l| t.contains(l));
    (t.starts_with("audio/") || t.starts_with("video/") || t.starts_with("application/ogg")) && !list
}

/// The first stream address in the playlist file at `url`, or `url` itself
/// when a stream answers there.
fn read_stream_url(url: &str) -> Result<String, String> {
    let res = directory::client()?
        .get(url)
        .send()
        .map_err(|e| format!("couldn't read the playlist file: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("the playlist file's server answered {}", res.status().as_u16()));
    }
    if res.headers().get("content-type").and_then(|t| t.to_str().ok()).is_some_and(is_audio) {
        return Ok(url.to_string());
    }
    // The address can name anything, also something endless.
    let mut bytes = Vec::new();
    res.take(station_file::MAX_STATION_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("couldn't read the playlist file: {e}"))?;
    if bytes.len() > station_file::MAX_STATION_FILE_BYTES {
        return Err("the playlist file is too large to be a station's".into());
    }
    first_stream_url(&station_file::decode_text(&bytes)).ok_or_else(|| "no stream address in the playlist file".into())
}

/// A station whose address is a playlist file, with the stream that file
/// names as its address. It stays known at the file's address too, so the row
/// it was picked from is still the same station.
pub fn with_stream(station: Station) -> Result<Station, String> {
    if !is_playlist_url(&station.url) {
        return Ok(station);
    }
    let stream = read_stream_url(&station.url)?;
    Ok(if stream == station.url { station } else { moved_to(station, stream) })
}

/// The user's copy of a station, at the address of a playlist file it is known
/// by: read again when it plays, and still known at its last stream.
pub fn at_file(mine: Station, file: String) -> Station {
    let former_urls = mine.urls().into_iter().filter(|u| *u != file).map(String::from).collect();
    Station { url: file, former_urls, ..mine }
}

fn moved_to(station: Station, stream: String) -> Station {
    let file = station.url.clone();
    let mut former_urls: Vec<String> = station.former_urls.iter().filter(|u| **u != stream && **u != file).cloned().collect();
    former_urls.insert(0, file);
    former_urls.truncate(MAX_FORMER_URLS);
    // A station of the user's own goes by its address.
    let id = if station.uuid.is_none() { stream.clone() } else { station.id.clone() };
    Station { id, url: stream, former_urls, ..station }
}

/// The station an address plays. A playlist file is read for its first
/// stream; a station the directory lists gets its name, logo, country and
/// tags from it (and is refreshed and counted like one found in Discover),
/// still playing the address given. A name typed by the user stays theirs.
pub fn station_at(url: &str, typed_name: Option<&str>) -> Result<Station, String> {
    let mut stream = url.to_string();
    if is_playlist_url(url) {
        stream = read_stream_url(url)?;
    }
    let name = typed_name.map(super::trim).filter(|n| !n.is_empty());
    // A typed name is the user's own, whether or not the directory lists it.
    let mut station = Station { name: name.clone().unwrap_or_else(|| host_name(&stream)), own_name: name.is_some(), ..Station::at(&stream, None, None) };
    let mut urls = vec![stream.clone()];
    if url != stream {
        urls.push(url.to_string());
    }
    for u in urls {
        match directory::by_url(&u) {
            Ok(Some(listed)) => {
                station = Station { url: stream.clone(), ..listed };
                if let Some(n) = name {
                    station.name = n;
                    station.own_name = true;
                }
                break;
            }
            Ok(None) => {}
            Err(e) => {
                log::error!("live radio: couldn't look the station up in the directory: {e}");
                break;
            }
        }
    }
    Ok(station)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlist_files_are_told_from_streams() {
        assert!(is_playlist_url("https://x/listen.pls"));
        assert!(is_playlist_url("http://x/a.M3U?sid=1"));
        assert!(!is_playlist_url("https://x/live.m3u8"));
        assert!(!is_playlist_url("https://x/stream"));
    }

    #[test]
    fn the_first_stream_of_a_pls_or_m3u_is_read() {
        let pls = "[playlist]\nNumberOfEntries=2\nFile1=https://ice1.example/fip.mp3\nTitle1=FIP\nFile2=http://b\n";
        assert_eq!(first_stream_url(pls).as_deref(), Some("https://ice1.example/fip.mp3"));
        let m3u = "#EXTM3U\r\n#EXTINF:-1,Station\r\n  http://stream.example:8000/live  \r\n";
        assert_eq!(first_stream_url(m3u).as_deref(), Some("http://stream.example:8000/live"));
        assert_eq!(first_stream_url("#EXTM3U\nnothing"), None);
        assert_eq!(first_stream_url("file12 = https://c"), Some("https://c".into()));
    }

    #[test]
    fn a_station_behind_a_playlist_file_plays_its_stream() {
        let file = Station::at("https://x/listen.pls", Some("X"), None);
        let own = moved_to(file.clone(), "https://ice/x".into());
        assert_eq!((own.id.as_str(), own.url.as_str(), own.name.as_str()), ("https://ice/x", "https://ice/x", "X"));
        assert!(own.same(&file));
        let listed = moved_to(Station { id: "u".into(), uuid: Some("u".into()), former_urls: vec!["https://ice/x".into(), "https://old".into()], ..file }, "https://ice/x".into());
        assert_eq!((listed.id.as_str(), listed.former_urls), ("u", vec!["https://x/listen.pls".to_string(), "https://old".to_string()]));
        // Any other address is left as it is, and nothing is fetched.
        let stream = Station::at("https://x/live.m3u8", None, None);
        assert_eq!(with_stream(stream.clone()).unwrap(), stream);
    }

    #[test]
    fn a_stream_is_told_from_a_list_by_what_the_server_says() {
        for audio in ["audio/mpeg", "Audio/AAC; charset=x", "application/ogg", "video/mp4"] {
            assert!(is_audio(audio), "{audio}");
        }
        for list in ["audio/x-mpegurl", "audio/x-scpls", "application/pls+xml", "audio/m3u", "text/plain", "application/octet-stream", ""] {
            assert!(!is_audio(list), "{list}");
        }
    }

    #[test]
    fn a_hosts_name_names_a_station_of_ones_own() {
        assert_eq!(host_name("https://www.radio.example:8000/live?x"), "radio.example");
        assert_eq!(host_name("http://stream.example"), "stream.example");
    }
}
