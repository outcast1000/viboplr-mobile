//! A station opened from outside the app: a `viboplr://station` link, or a
//! `.pls` / `.m3u` file (#30). The app's activity takes them from Android
//! (`OpenedStations.kt`, over JNI) before the deep-link plugin sees them, and
//! they wait here for the webview, which takes each once: a reload of the page
//! or a new activity finds nothing to open again. The newest one wins.
//!
//! What arrives is untrusted. Nothing here fetches, plays or keeps it: the
//! webview asks the user first (`src/liveRadio/OpenStation.tsx`).

use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};

use super::station_file::{self, StationFile, MAX_STATION_FILE_BYTES};

/// Tells the webview to take what was opened (`live_radio_opened`).
pub const OPENED_EVENT: &str = "live-radio-opened";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Opened {
    /// The link as it came; the webview reads it (`src/utils/appLinks.ts`).
    Link { link: String },
    /// A file that is still being read: the event comes again once it is.
    Reading,
    File { name: Option<String>, file: FileAnswer },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum FileAnswer {
    Read(StationFile),
    Problem(Problem),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Problem {
    TooLarge,
    Unreadable,
}

struct Waiting {
    /// Counts what arrived: a file read late never replaces something newer.
    ticket: i64,
    opened: Option<Opened>,
}

static WAITING: Mutex<Waiting> = Mutex::new(Waiting { ticket: 0, opened: None });
static TELL: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

/// At startup. What arrived before it is found by the webview's first take.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    let tell = move || {
        if let Err(e) = app.emit(OPENED_EVENT, ()) {
            log::error!("live radio: telling the webview that a station was opened failed: {e}");
        }
    };
    if TELL.set(Box::new(tell)).is_err() {
        log::error!("live radio: the core started twice in one process: opened stations go to the first");
    }
}

impl Waiting {
    fn arrived(&mut self, opened: Opened) -> i64 {
        self.ticket += 1;
        self.opened = Some(opened);
        self.ticket
    }

    /// The file `ticket` stands for was read. False when something newer arrived.
    fn read(&mut self, ticket: i64, opened: Opened) -> bool {
        let wanted = ticket == self.ticket;
        if wanted {
            self.opened = Some(opened);
        }
        wanted
    }

    /// Handed over once, except that a file still being read stays.
    fn take(&mut self) -> Option<Opened> {
        match self.opened {
            Some(Opened::Reading) => Some(Opened::Reading),
            _ => self.opened.take(),
        }
    }
}

/// `viboplr://station?…`, and no other link: the rest are the plugins' (a
/// sign-in coming back), as the deep-link plugin hands them over.
fn is_station_link(link: &str) -> bool {
    const START: &str = "viboplr://station";
    let link = link.trim();
    let Some(start) = link.get(..START.len()) else { return false };
    let rest = &link[START.len()..];
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    start.eq_ignore_ascii_case(START) && (rest.is_empty() || rest.starts_with('?'))
}

/// A `.pls`, by its name, else its type, else its first line (many apps name
/// neither).
fn is_pls(name: &str, mime: &str, text: &str) -> bool {
    if name.ends_with(".pls") || name.ends_with(".m3u") {
        return name.ends_with(".pls");
    }
    mime.contains("pls") || text.trim_start().get(..10).is_some_and(|t| t.eq_ignore_ascii_case("[playlist]"))
}

/// What a file holds. `bytes`: its start, at most one byte more than
/// `MAX_STATION_FILE_BYTES`; None when it couldn't be read.
fn file(name: Option<&str>, mime: Option<&str>, bytes: Option<&[u8]>) -> FileAnswer {
    let lower = name.unwrap_or("").trim().to_lowercase();
    if lower.ends_with(".m3u8") {
        return FileAnswer::Read(StationFile::Hls);
    }
    let Some(bytes) = bytes else { return FileAnswer::Problem(Problem::Unreadable) };
    if bytes.len() > MAX_STATION_FILE_BYTES {
        return FileAnswer::Problem(Problem::TooLarge);
    }
    let text = station_file::decode_text(bytes);
    FileAnswer::Read(station_file::parse(&text, is_pls(&lower, &mime.unwrap_or("").to_lowercase(), &text)))
}

fn tell() {
    // Not set yet: the app is starting, and its first take finds it.
    if let Some(tell) = TELL.get() {
        tell();
    }
}

/// What was opened and not handed over yet, once.
#[tauri::command]
pub fn live_radio_opened() -> Option<Opened> {
    WAITING.lock().unwrap().take()
}

/// `OpenedStations` (Kotlin, in the app module).
#[cfg(target_os = "android")]
mod entry {
    use jni::objects::{JByteArray, JClass, JString};
    use jni::sys::{jboolean, jlong};
    use jni::EnvUnowned;

    use super::*;

    /// Whether the link is live radio's. Kept for the webview only when
    /// `fresh`: not one Android hands over again. Never logged: another
    /// link's query can carry a sign-in code.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_alex_viboplr_mobile_OpenedStations_link<'caller>(
        mut unowned_env: EnvUnowned<'caller>,
        _class: JClass<'caller>,
        link: JString<'caller>,
        fresh: jboolean,
    ) -> jboolean {
        unowned_env
            .with_env(|env| -> Result<_, jni::errors::Error> {
                let link = link.try_to_string(env)?;
                let ours = is_station_link(&link);
                if ours && fresh {
                    WAITING.lock().unwrap().arrived(Opened::Link { link });
                    tell();
                }
                Ok(ours)
            })
            .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
    }

    /// A file arrived and is being read; the ticket goes back with it.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_alex_viboplr_mobile_OpenedStations_reading<'caller>(_env: EnvUnowned<'caller>, _class: JClass<'caller>) -> jlong {
        let ticket = WAITING.lock().unwrap().arrived(Opened::Reading);
        tell();
        ticket
    }

    /// The file's name, type and bytes, each null when unknown or unreadable.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_alex_viboplr_mobile_OpenedStations_read<'caller>(
        mut unowned_env: EnvUnowned<'caller>,
        _class: JClass<'caller>,
        ticket: jlong,
        name: JString<'caller>,
        mime: JString<'caller>,
        bytes: JByteArray<'caller>,
    ) {
        unowned_env
            .with_env(|env| -> Result<_, jni::errors::Error> {
                let name = if name.is_null() { None } else { Some(name.try_to_string(env)?) };
                let mime = if mime.is_null() { None } else { Some(mime.try_to_string(env)?) };
                let bytes = if bytes.is_null() { None } else { Some(env.convert_byte_array(&bytes)?) };
                let file = file(name.as_deref(), mime.as_deref(), bytes.as_deref());
                if WAITING.lock().unwrap().read(ticket, Opened::File { name, file }) {
                    tell();
                }
                Ok(())
            })
            .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_station_links_are_taken_from_the_plugins() {
        for ours in [
            "viboplr://station?url=https%3A%2F%2Fice.example%2Flive&name=FM",
            "viboplr://station/?url=http://ice.example/",
            "VIBOPLR://Station?url=x",
            // Without a usable address: the user is told.
            "viboplr://station",
            " viboplr://station/ ",
        ] {
            assert!(is_station_link(ours), "{ours}");
        }
        for theirs in [
            "viboplr://community/auth?code=abc",
            "viboplr://plugin/community/subject?id=1",
            "viboplr://lastfm?token=station",
            "viboplr://stations?url=https://a.example",
            "viboplr://station.example?code=1",
            "viboplr://station/auth?code=1",
            "viboplr://play?title=Song&artist=Band",
            "viboplr://x?next=viboplr://station?url=1",
            "viboplr:station?url=x",
            "https://station?url=x",
            "viboplr://statioλ?url=x",
            "",
        ] {
            assert!(!is_station_link(theirs), "{theirs}");
        }
    }

    #[test]
    fn what_was_opened_is_handed_over_once_and_the_newest_wins() {
        let link = |l: &str| Opened::Link { link: l.into() };
        let read = || Opened::File { name: None, file: FileAnswer::Problem(Problem::Unreadable) };
        let mut w = Waiting { ticket: 0, opened: None };
        assert_eq!(w.take(), None);
        w.arrived(link("a"));
        w.arrived(link("b"));
        assert_eq!(w.take(), Some(link("b")));
        assert_eq!(w.take(), None);

        // A file is there, still being read, until it was.
        let ticket = w.arrived(Opened::Reading);
        assert_eq!(w.take(), Some(Opened::Reading));
        assert_eq!(w.take(), Some(Opened::Reading));
        assert!(w.read(ticket, read()));
        assert_eq!(w.take(), Some(read()));
        assert_eq!(w.take(), None);

        // A link opened while a slow file is read: the file is dropped.
        let slow = w.arrived(Opened::Reading);
        w.arrived(link("c"));
        assert!(!w.read(slow, read()));
        assert_eq!(w.take(), Some(link("c")));
    }

    fn urls(f: FileAnswer) -> Vec<String> {
        match f {
            FileAnswer::Read(StationFile::Stations { entries }) => entries.into_iter().map(|e| e.url).collect(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_file_is_read_by_its_name_its_type_or_its_first_line() {
        let pls: &[u8] = b"[playlist]\nFile1=http://a.example/1\n";
        let m3u: &[u8] = b"#EXTM3U\nhttp://a.example/1\n";
        assert_eq!(urls(file(Some("Jazz FM.PLS"), Some("application/octet-stream"), Some(pls))), ["http://a.example/1"]);
        assert_eq!(urls(file(None, Some("audio/x-scpls"), Some(b"File1=http://a.example/1"))), ["http://a.example/1"]);
        assert_eq!(urls(file(Some("12"), None, Some(pls))), ["http://a.example/1"]);
        assert_eq!(urls(file(Some("a.m3u"), Some("audio/x-mpegurl"), Some(m3u))), ["http://a.example/1"]);
        assert_eq!(urls(file(None, None, Some(m3u))), ["http://a.example/1"]);
        assert!(urls(file(None, None, Some(b""))).is_empty());
    }

    #[test]
    fn what_cant_be_opened_says_why() {
        assert_eq!(file(Some("a.pls"), None, None), FileAnswer::Problem(Problem::Unreadable));
        assert_eq!(file(Some("a.m3u"), None, Some(&vec![b'#'; MAX_STATION_FILE_BYTES + 1])), FileAnswer::Problem(Problem::TooLarge));
        assert!(urls(file(Some("a.m3u"), None, Some(&vec![b'#'; MAX_STATION_FILE_BYTES]))).is_empty());
        assert_eq!(file(Some("Live.M3U8"), None, Some(b"http://a.example/1")), FileAnswer::Read(StationFile::Hls));
        assert_eq!(file(Some("a.m3u"), None, Some(b"song.mp3")), FileAnswer::Read(StationFile::Playlist));
    }

    #[test]
    fn the_webview_reads_these_shapes() {
        let json = |o: Opened| serde_json::to_string(&o).unwrap();
        assert_eq!(json(Opened::Reading), r#"{"kind":"reading"}"#);
        assert_eq!(json(Opened::Link { link: "l".into() }), r#"{"kind":"link","link":"l"}"#);
        assert_eq!(
            json(Opened::File { name: Some("a.m3u".into()), file: file(None, None, Some(b"http://a")) }),
            r#"{"kind":"file","name":"a.m3u","file":{"kind":"stations","entries":[{"url":"http://a","name":null}]}}"#
        );
        assert_eq!(json(Opened::File { name: None, file: FileAnswer::Problem(Problem::TooLarge) }), r#"{"kind":"file","name":null,"file":{"kind":"tooLarge"}}"#);
    }
}
