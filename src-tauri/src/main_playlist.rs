// Copied from ViboPLR src-tauri/src/main_playlist.rs @ d0c97b9e; trimmed for mobile.
//
// The live queue on disk: `main-playlist/manifest.json` (the entries) and
// `state.json` (index, mode, position). Cut: the cover and thumbnail cache
// (`set_cover`, `set_thumb*`, `remove_thumb`, `existing_thumbs`, `gc`,
// `track_paths`): mobile shows art through the `vibo-art` scheme instead.

use crate::models::{BundleManifest, MainPlaylistState};
use std::path::{Path, PathBuf};

const MANIFEST_FILE: &str = "manifest.json";
const STATE_FILE: &str = "state.json";

fn folder(profile_dir: &Path) -> PathBuf {
    profile_dir.join("main-playlist")
}

pub fn ensure_dirs(profile_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(folder(profile_dir)).map_err(|e| format!("create main-playlist dir: {}", e))
}

fn atomic_write(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    // Append ".tmp" to the full filename (so `manifest.json.tmp`, not `manifest.tmp`).
    // Path::with_extension replaces the extension, which is not what we want here.
    let mut tmp_os = dest.as_os_str().to_owned();
    tmp_os.push(".tmp");
    let tmp = PathBuf::from(tmp_os);
    std::fs::write(&tmp, bytes).map_err(|e| format!("write tmp: {}", e))?;
    std::fs::rename(&tmp, dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("rename tmp: {}", e)
    })
}

pub fn write(
    profile_dir: &Path,
    manifest: Option<&BundleManifest>,
    state: Option<&MainPlaylistState>,
) -> Result<(), String> {
    ensure_dirs(profile_dir)?;
    if let Some(m) = manifest {
        let json = serde_json::to_vec_pretty(m).map_err(|e| format!("serialize manifest: {}", e))?;
        atomic_write(&folder(profile_dir).join(MANIFEST_FILE), &json)?;
    }
    if let Some(s) = state {
        let json = serde_json::to_vec_pretty(s).map_err(|e| format!("serialize state: {}", e))?;
        atomic_write(&folder(profile_dir).join(STATE_FILE), &json)?;
    }
    Ok(())
}

/// The saved manifest and state; either is `None` when missing or unreadable.
pub fn read(profile_dir: &Path) -> (Option<BundleManifest>, Option<MainPlaylistState>) {
    let f = folder(profile_dir);
    (read_json::<BundleManifest>(&f.join(MANIFEST_FILE)), read_json::<MainPlaylistState>(&f.join(STATE_FILE)))
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    match std::fs::read_to_string(path) {
        Ok(s) => match serde_json::from_str::<T>(&s) {
            Ok(v) => Some(v),
            Err(e) => {
                log::warn!("main_playlist: failed to parse {}: {}", path.display(), e);
                None
            }
        },
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{BundleTrack, MixtapeType};

    #[test]
    fn write_then_read_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = BundleManifest {
            version: 1,
            title: "Queue".into(),
            mixtape_type: MixtapeType::Custom,
            metadata: Default::default(),
            created_at: "2026-12-12T00:00:00Z".into(),
            created_by: None,
            cover: None,
            tracks: vec![BundleTrack {
                title: "Song".into(),
                artist: "Artist".into(),
                album_artist: None,
                album: Some("Album".into()),
                duration_secs: Some(200.0),
                file: Some("subsonic://host/abc".into()),
                thumb: None,
                format: None,
                image_url: None,
                media_type: None,
                is_live: None,
            }],
        };
        let state = MainPlaylistState { queue_index: 0, queue_mode: "repeat-all".into(), position_ms: 1234 };
        write(dir.path(), Some(&manifest), Some(&state)).unwrap();
        let (m, s) = read(dir.path());
        assert_eq!(m.unwrap().tracks[0].file.as_deref(), Some("subsonic://host/abc"));
        let s = s.unwrap();
        assert_eq!((s.queue_index, s.queue_mode.as_str(), s.position_ms), (0, "repeat-all", 1234));
    }

    #[test]
    fn a_state_without_position_reads_as_the_start() {
        let dir = tempfile::tempdir().unwrap();
        ensure_dirs(dir.path()).unwrap();
        std::fs::write(folder(dir.path()).join(STATE_FILE), r#"{"queueIndex":3,"queueMode":"normal"}"#).unwrap();
        let (_, s) = read(dir.path());
        assert_eq!(s.unwrap().position_ms, 0);
    }
}
