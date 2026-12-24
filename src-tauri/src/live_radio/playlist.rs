//! A station added by its address: a stream, or a `.pls` / `.m3u` playlist
//! file naming one.

use super::{directory, is_http, Station};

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

/// The station an address plays. A playlist file is read for its first
/// stream; a station the directory lists gets its name, logo, country and
/// tags from it (and is refreshed and counted like one found in Discover),
/// still playing the address given. A name typed by the user stays theirs.
pub fn station_at(url: &str, typed_name: Option<&str>) -> Result<Station, String> {
    let mut stream = url.to_string();
    if is_playlist_url(url) {
        let res = directory::client()?
            .get(url)
            .send()
            .map_err(|e| format!("couldn't read the playlist file: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("the playlist file's server answered {}", res.status().as_u16()));
        }
        let text = res.text().map_err(|e| format!("couldn't read the playlist file: {e}"))?;
        stream = first_stream_url(&text).ok_or("no stream address in the playlist file")?;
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
    fn a_hosts_name_names_a_station_of_ones_own() {
        assert_eq!(host_name("https://www.radio.example:8000/live?x"), "radio.example");
        assert_eq!(host_name("http://stream.example"), "stream.example");
    }
}
