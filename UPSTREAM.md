# Upstream (desktop) files

Files copied from the Vibo desktop app (`F:\code\viboplr\ViboPLR`, GitHub `outcast1000/viboplr`), and the desktop commit each copy matches. Use this to port desktop fixes into the copies deliberately.

**Baseline:** `d0c97b9eab5af852d1dd98eb25408e4a151570c2` (v1.0.127-beta.2, 2026-12-09). The Milestone 1 Rust core was copied on 2026-12-12.

To see what changed upstream in a copied file since its recorded commit:

```bash
git -C ../ViboPLR log --oneline <commit>..main -- <desktop path>
git -C ../ViboPLR diff <commit>..main -- <desktop path>
```

(`scripts/upstream-diff.mjs` will run this over every row below; it is still to be written.)

Status: `planned` → `copied` → `in sync` (checked against a newer upstream commit) / `diverged` (deliberately different; say why).

## Rust (`src-tauri/src/`)

| Desktop path | Mobile path | Commit | Status | Milestone | Notes |
| --- | --- | --- | --- | --- | --- |
| `src-tauri/src/subsonic.rs` | `src-tauri/src/subsonic.rs` | d0c97b9e | diverged | 1 | Adds `scrobble_url` (milestone 2): the URL `scrobble` calls for a counted play, with `time={startedAtMs}`, for the playback service to send itself |
| `src-tauri/src/jellyfin.rs` | `src-tauri/src/jellyfin.rs` | d0c97b9e | diverged | 1 | Cut `trickplay_tiles` and the `Trickplay` set (video seek thumbnails; needs `image`) with its test; dropped `test_the_learnt_type_is_saved_on_the_collection` (needs `commands::jellyfin_client_for`). `scanner` calls go to the local excerpt. Adds `played_request` (milestone 2): the URL, older-route fallback and Authorization header `mark_played` uses, with `datePlayed={startedAtIso}`, for the playback service to send itself |
| `src-tauri/src/media_server.rs` | `src-tauri/src/media_server.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/server_detect.rs` | `src-tauri/src/server_detect.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/user_url.rs` | `src-tauri/src/user_url.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/error_chain.rs` | `src-tauri/src/error_chain.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/sync.rs` | `src-tauri/src/sync.rs` | d0c97b9e | copied | 1 | Unchanged; `scanner::split_genres` from the local excerpt |
| `src-tauri/src/placeholder_names.rs` | `src-tauri/src/placeholder_names.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/models.rs` | `src-tauri/src/models.rs` | d0c97b9e | diverged | 1 | Cut `ScanProgress::from_step` and `test_scan_mode_serializes_lowercase` (folder-scan steps). Local-scan types otherwise kept for now. `MainPlaylistState` gains `position_ms` (defaulted), so a restart resumes inside the track |
| `src-tauri/src/db/mod.rs` | `src-tauri/src/db/mod.rs` | d0c97b9e | copied | 1 | Module list trimmed to the copied modules. Schema, migrations and the `image_providers` seed kept whole, so later modules drop in unchanged. `timing` and `image_provider` are local copies |
| `src-tauri/src/db/tracks.rs` | `src-tauri/src/db/tracks.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/db/albums.rs` | `src-tauri/src/db/albums.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/db/artists.rs` | `src-tauri/src/db/artists.rs` | d0c97b9e | copied | 1 | Unchanged |
| `src-tauri/src/db/collections.rs` | `src-tauri/src/db/collections.rs` | d0c97b9e | copied | 1 | Cut `delete_tracks_under_dir`, `delete_track_at_path` and their test (local-folder cleanup after a failed download; see Back to desktop). Local collection kinds otherwise kept for now |
| `src-tauri/src/timing.rs` | `src-tauri/src/timing.rs` | d0c97b9e | copied | 1 | Unchanged; `db::Database::new` times its startup steps with it, and mobile logs them |
| `src-tauri/src/scanner.rs` (excerpt) | `src-tauri/src/scanner.rs` | d0c97b9e | copied | 1 | Only `VIDEO_EXTENSIONS`, `fix_encoding`, `clean_tag`, `split_genres`, `VIDEO_TAG_NOISE` and their tests, so `crate::scanner::` call sites stay unchanged |
| `src-tauri/src/image_provider/mod.rs` (excerpt) | `src-tauri/src/image_provider.rs` | d0c97b9e | copied | 1 | Only the `core:` provider ids and `is_core_provider`, which the schema seed uses. The folder and embedded rows are seeded but never resolve on mobile; revisit in milestone 3 |
| `src-tauri/tests/fixtures/entity-key-fold.json`, `loose-title-key.json` | same | d0c97b9e | copied | 1 | Shared fixtures `db/tests.rs` reads; the TS copies of `likeKeys.ts` and `normalize.ts` must use them too |
| `src-tauri/src/db/search.rs` | `src-tauri/src/db/search.rs` | d0c97b9e | copied | 2 | Code unchanged. Cut the module's own tests of `search_information_values` (12, with the helpers `info_type_ids`, `lyrics_type_id`, `put_lyric`, `terms_search` and the `SYNCED` fixture): they write through the information store (`info_upsert_value`, `info_sync_types`), which isn't copied |
| `src-tauri/src/db/tags.rs` | `src-tauri/src/db/tags.rs` | d0c97b9e | copied | 1 | Unchanged. Moved up from milestone 2: `db/tracks.rs` needs it |
| `src-tauri/src/db/likes.rs` | `src-tauri/src/db/likes.rs` | d0c97b9e | copied | 1 | Unchanged (its 3 playlist tests came back with `db/playlists.rs`). Moved up from milestone 2: tracks and albums need it |
| `src-tauri/src/db/history.rs` | `src-tauri/src/db/history.rs` | d0c97b9e | copied | 1 | Unchanged. Moved up from milestone 2: `db/likes.rs` matches likes to the library through `resolve_history_library` |
| `src-tauri/src/db/mixes.rs` | `src-tauri/src/db/mixes.rs` | d0c97b9e | copied | 2 | |
| `src-tauri/src/db/auto_playlists.rs` | `src-tauri/src/db/auto_playlists.rs` | d0c97b9e | copied | 2 | |
| `src-tauri/src/db/playlists.rs` | `src-tauri/src/db/playlists.rs` | d0c97b9e | copied | 2 | |
| `src-tauri/src/main_playlist.rs` | `src-tauri/src/main_playlist.rs` | d0c97b9e | copied | 2 | Only `write`, `read` (returns manifest and state, no thumbs), `ensure_dirs`, `atomic_write`, `read_json`. Cut the cover and thumbnail cache (`set_cover`, `set_thumb*`, `remove_thumb`, `existing_thumbs`, `gc`, `track_paths`, `clear`): art comes through the `vibo-art` scheme. Own tests |
| `src-tauri/src/commands/history.rs` | `src-tauri/src/history.rs` | d0c97b9e | copied | 2 | Only `history_recent_page`, `history_tracks_page`, `history_artists_page`, `get_history_play_count` and `get_history_plays_page`, run on the core's blocking pool; errors are logged. Plus `plugin_record_history_plays_batch` (desktop `commands/plugins.rs`, async there since worktree-1) for the Community plugin's shared history |
| `src-tauri/src/commands/library.rs` (`set_entity_like_state`, `get_track_like_states`), `commands/mod.rs` (`EntityLikePayload`, `TrackLikeQuery`) | `src-tauri/src/likes.rs` | d0c97b9e | copied | 2 | Run on the core's blocking pool; the like's `image_url` is never stored. Liked songs come from `db.pick_liked_entities` (already copied), not the desktop's liked system playlist, so `db/playlists.rs` isn't needed for them. Mobile adds `get_entity_like_state` (an album's, artist's or tag's state by name, from the durable store) for their menus |
| `src-tauri/src/commands/history.rs` (`build_radio_station`, `pick_radio_seeds`) | `src-tauri/src/radio.rs` | d0c97b9e | copied | 2 | Default `RadioOptions` (no radio settings on the phone yet). `build_radio_from_hints` (a seed the library lacks, from provider hints) waits for plugins, milestone 3 |
| `src/hooks/useHome.ts` (shelf queries) | `src-tauri/src/home.rs`, `src/home/Home.tsx` | d0c97b9e | diverged | 2 | The shelves are assembled in the core (one call each, playable tracks) from the same queries: auto mixes for Made for you / Discover by decade, `pick_forgotten_mixes`, and Your lists (latest additions in 30 days, most played in 30 days with 2+ plays, liked, never played). Not ported: Latest play (replaced by Continue — `src/home/ContinueCard.tsx` + `continue.ts`, `src-tauri/src/continuity.rs`: the session another device left, from the Community plugin's `continuity.onFetch`, matched by server item then by name), Customize Home, plugin shelves, opt-in shelves |
| `src-tauri/src/commands/collections.rs` (`update_collection`, `update_server_connection`, `verify_server_connection`, `test_collection_connection`), `commands/mod.rs` (`is_collection_due_for_auto_update` + its tests) | `src-tauri/src/servers.rs` | d0c97b9e | diverged | 2 | Servers only. Credentials stay Keystore ciphertext (encrypted on save, decrypted to verify). No `server-connect-step` events and no queue prefix rewrite (the queue rebuilds stream URLs from track ids). New servers get auto-update on, every 6 hours (desktop: off); the check runs at launch and every minute while the process lives |
| `src/components/EditCollectionModal.tsx` | `src/servers/EditServer.tsx` | d0c97b9e | diverged | 2 | Server fields only, a full screen instead of a modal |
| `src-tauri/src/image_provider/server.rs` (`classify_cover_response`, `NAVIDROME_PLACEHOLDERS` + their tests) | `src-tauri/src/cover_check.rs` | b0749ef0 | copied | 2 | Only the check; `art.rs` does the fetching. Adds `is_navidrome_placeholder`, which `art.rs` also runs over covers cached before the check existed |
| `src-tauri/src/db/plugin_storage.rs` | `src-tauri/src/db/plugin_storage.rs` | b0749ef0 | copied | 3 | Unchanged |
| `src-tauri/src/db/providers.rs` | `src-tauri/src/db/providers.rs` | b0749ef0 | copied | 3 | The information-type half only (`info_*`); the image-provider half and the priority setters are cut (no provider settings on mobile yet). Adds `info_retire_providers`: the schema seeds `core:local-lyrics` and `core:jellyfin`, which can't answer on a phone, and mobile switches them off at every start. Its tests came along into `db/tests.rs` (the `test_info_*` set and `test_respell_moves_cached_information_values`), plus `test_retired_core_providers_stay_off` |
| `src-tauri/src/plugin_worker.rs` | `src-tauri/src/plugin_worker.rs` | b0749ef0 | copied | 3 | Unchanged, with its tests. The main window is built in code (`lib.rs` `main_window`, `"create": false`) for its CSP hook, as on the desktop |
| `src-tauri/plugin-worker-csp.txt` | `src-tauri/plugin-worker-csp.txt` | b0749ef0 | copied | 3 | Unchanged; `vite.config.ts` reads it for the dev server, as on the desktop |
| `src-tauri/src/commands/plugins.rs` (`plugin_fetch`, `plugin_fetch_cancel`, `flatten_response_headers`) | `src-tauri/src/plugins.rs` | b0749ef0 | diverged | 3 | No `insecure`; every fetch is scoped (no grant, no network); the log line names the host, not the URL. `plugin_list` and storage commands are mobile's own (bundled Community plugin, installed copy takes precedence) |
| `src-tauri/src/commands/library.rs` (`find_tracks_by_metadata`) | `src-tauri/src/library.rs` | b0749ef0 | diverged | 3 | Without the `loose` tier (playback only on the desktop) |
| `src-tauri/src/plugin_signing.rs` | `src-tauri/src/plugin_signing.rs` | b0749ef0 | copied | 3 | Cut the folder-scan helpers (`verify_scanned`, `status_json`, `SignatureStatus::as_str`); the rest and its tests unchanged, with `tests/fixtures/plugin-signing/`. Used by `plugin_update.rs` (mobile's own) for the bundled plugins' self-update |
| `src-tauri/src/cue_sheets.rs` | `src-tauri/src/cue_sheets.rs` | b0749ef0 | copied | 4 | Unchanged, with its tests. Files in `<app data>/cue-sheets/` |
| `src-tauri/src/commands/library.rs` (`cue_sheet_get`, `cue_sheet_list`, `cue_sheet_set`, `cue_sheet_delete`) | `src-tauri/src/cues.rs` | b0749ef0 | copied | 4 | Run on the core's blocking pool; the app data folder comes from the handle (mobile's `AppState` holds only the database). Same `cue-sheet-changed` event |
| `src-tauri/src/commands/waveforms.rs` (`get_cached_waveform`, `cache_waveform`) | `src-tauri/src/waveforms.rs` | b0749ef0 | diverged | 4 | Cut `analyze_waveform_ffmpeg` / `cancel_waveform_analysis` (the phone computes no waveform). A read error is a miss, logged. Adds `track_audio_extras` (album artist and codec for a lookup's facts) |
| `src-tauri/src/commands/plugins.rs` (`info_*`), `commands/servers.rs` (`get_server_lyrics`) | `src-tauri/src/information.rs` | b0749ef0 | diverged | 3 | Same command names and tuples, so the copied `infoFetchChain.ts` calls them unchanged. `get_server_lyrics` asks up to two library copies of the song through mobile's `servers::client_for` |
| `src-tauri/src/commands/library.rs` (`find_artist_by_name`, `find_album_by_name`) | `src-tauri/src/library.rs` | b0749ef0 | copied | 3 | For a plugin's `ui.navigateToEntity` |
| `src-tauri/src/db/tests.rs` | `src-tauri/src/db/tests.rs` | d0c97b9e | copied | 2 | Re-copied whole with `db/playlists.rs`, `db/auto_playlists.rs` and `db/mixes.rs`. Dropped 25 tests that need modules not yet copied: the information store (`info_*`, `test_respell_moves_cached_information_values`), image providers, the plugin scheduler, `test_both_readers_open_the_real_file_before_migrations_run`, `test_run_once_runs_a_pass_once_and_retries_a_failed_one`. Re-copy whole again as those arrive. Mobile change: `record_spaced_plays` and the two radio seed tests that use it (see Back to desktop) |
| `src-tauri/src/downloader.rs` (excerpt) | `src-tauri/src/downloader.rs` | 8b36a15b | copied | 4 | Only `sniff_media_ext` with its tests (mobile names files by the server id, hashed when it isn't plain, so `sanitize_filename` isn't needed). The rest (formats, layouts, `download_file`, tag writing, `replace_file_safely`) is cut: mobile's offline copies (`downloads.rs`, mobile's own) live in app storage, are never tagged or scanned, and stream through their own loop with progress and cancel |
| `src-tauri/src/commands/updates.rs` | `src-tauri/src/app_update.rs` | ce2ca650 | diverged | 4 | Rewritten, not copied: the desktop drives `tauri-plugin-updater`, which has no Android side. Same channels (stable skips prereleases, beta takes the newest of either), same 3-try retry of transient failures. Mobile reads the releases list for both channels, downloads the APK itself (size and GitHub's SHA-256 checked) and installs through `tauri-plugin-vibo-update` (PackageInstaller); Android's same-key rule stands in for minisign |

## TypeScript (`src/`)

| Desktop path | Mobile path | Commit | Status | Milestone | Notes |
| --- | --- | --- | --- | --- | --- |
| `src/pluginWorker/rpc.ts`, `runtime.ts`, `host.ts`, `permissions.ts` | same | b0749ef0 + 51ab3435 | copied | 3 | Unchanged, plus the desktop's `continuity.onFetch` row (OWN) from 51ab3435 (worktree-1, not yet on main). Plus the `library.listLikes` / `applyLikes` rows (and their types in `types/plugin.ts`) from worktree-1's same-likes change; `plugin_list_likes` / `plugin_apply_likes` live in `src-tauri/src/likes.rs`, the DB half (`list_likes_for_sync`, `apply_synced_likes`) in `db/likes.rs`. Mobile's API (`src/plugins/api.ts`) stands in for `buildAPI` in `hooks/usePlugins.ts` |
| `src/utils/pluginFetchAbort.ts` | same | b0749ef0 | copied | 3 | Unchanged |
| `src/types/plugin.ts`, `pluginVisualizer.ts`, `informationTypes.ts` | same | b0749ef0 + 51ab3435 | copied | 3 | `plugin.ts` unchanged below its imports (plus `ContinuitySession` / `PluginContinuityAPI` / `continuity?` from 51ab3435, worktree-1, not yet on main), which come from `src/types/pluginDeps.ts` (loose stand-ins for desktop types not copied) |
| `src/__tests__/pluginWorker.test.ts`, `pluginFetchAbort.test.ts` | same | b0749ef0 | copied | 3 | Unchanged |
| `src/hooks/useAppUpdater.ts` (`humanizeUpdateError`) | `src/update/rules.ts` | ce2ca650 | diverged | 4 | Copied the error wording, cut the macOS/minisign branches, added Android's `INSTALL_*` codes. The hook is rewritten as `src/update/UpdateContext.tsx` (a context: the banner and Settings share it); `UpdateNoticeBanner.tsx` and Settings' update row as `src/update/UpdateViews.tsx`. Tests are mobile's own (`src/__tests__/updateRules.test.ts`) |
| `src/utils/infoFetchChain.ts` | same | b0749ef0 | copied | 3 | Cut `resolveInfoEntityId` / `resolveInfoEntityFacts` (lookups by name the control API needs); mobile's callers fill the entity's id and length. Test copied without those blocks (`src/__tests__/infoFetchValue.test.ts`) |
| `src/utils/infoValueEvents.ts`, `lyricsEvents.ts`, `serverLyrics.ts`, `lyrics.ts`, `formatCount.ts` | same | b0749ef0 | copied | 3 | Unchanged; tests copied (`lyricsEvents`, `serverLyrics`, `lyrics`, `formatCount`) |
| `src/utils/providerKey.ts` | same | b0749ef0 | copied | 3 | Unchanged; its test without the "merged bundled plugins" block (a desktop-only migration) |
| `src/hooks/useInformationTypes.ts` | same | b0749ef0 | copied | 3 | Unchanged |
| `src/components/pluginViews/htmlSanitize.ts` | `src/plugins/view/htmlSanitize.ts` | b0749ef0 | copied | 3 | Unchanged |
| `src/components/InformationSections.tsx`, `renderers/PluginViewSection.tsx`, `TitleLineInfo.tsx` | `src/info/InfoTabs.tsx` | b0749ef0 | diverged | 3 | Rewritten for a phone: one tab per type with something to show (a segmented control), lyrics that follow playback on Now Playing, `plugin_view` tabs, the title line. `pluginViewTree` and `sectionActionPayload` copied. Other display kinds say "not shown on mobile yet" |
| `src/components/PluginViewRenderer.tsx`, `pluginViews/pluginViews.tsx` | `src/plugins/view/PluginView.tsx` | b0749ef0 | diverged | 3 | The element kinds Community uses (text, button, layout, section, settings-row, toggle, select, confirm, track-row-list); others are a visible "not on mobile yet" line. Rows act through the native sheet. `rowActions` copied |
| `src/components/PlaceholderArt.tsx`, `PlaceholderArt.css` | `src/art/PlaceholderArt.tsx`, `.css` | b0b77cdd | copied | 3 | Unchanged |
| `src/components/EntityArtFallback.tsx`, `EntityArtFallback.css` | `src/art/EntityArtFallback.tsx`, `.css` | b0b77cdd | copied | 3 | Unchanged. Mobile's `Art` draws it for tracks too (the record, in the accent): it knows only the track id, not the artist the desktop's `TrackArtFallback` colours the label from. The skin variables it needs are in `styles.css` |
| `src-tauri/src/entity_image.rs`, `image_provider/`, `src/hooks/useImageResolver.ts`, `useImageCache.ts` | `src-tauri/src/entity_image.rs`, `src/art/entityImages.ts` | b0749ef0 | diverged | 3 | Rewritten for a phone: the webview walks the plugins' image providers (registration order; no Settings ordering yet) and the core keeps the answer in a cache capped at 64 MB, least recently used out first. The 24 h no-image record is a `.none` marker. Server artist pictures (`core:server`) not yet used |
| `src/hooks/useNowPlayingInfo.ts`, `components/NowPlayingInfoCycler.tsx` | `src/info/NowPlayingLines.tsx` | b0749ef0 | diverged | 3 | The chosen lines shown one under another, not cycled; a switch per line in Settings |
| `src/hooks/usePlugins.ts` (info sync, `invokeInfoFetch`, `informationTypes.*`, `lyrics.save`, `ui.navigateToEntity`, `ui.showNotification` actions) | `src/plugins/information.ts`, `api.ts`, `navigate.ts` | b0749ef0 | diverged | 3 | `DEFAULT_INFO_TYPE_ORDER` / `PRIORITY` copied. `lyrics.save` without `lyrics:files` (denied): Vibo's own store |
| `src/utils/cueSheet.ts`, `cueClip.ts`, `cueEvents.ts` | same | b0749ef0 | copied | 4 | `cueSheet.ts` inlines `formatMinSec`. Tests copied (`cueSheet` without the "cue context shaping" block, which tests `cueContext.ts`; `cueClip`, `cueEvents`) |
| `src/utils/cueOps.ts` | `src/cues/cueOps.ts` | b0749ef0 | diverged | 4 | The plugin save only. The song's album and length come from the library through `find_tracks_by_metadata`; cut the playing-entry and queue shortcuts (JS name matching) |
| `src/hooks/useCueSheet.ts` | `src/cues/useCueSheet.ts` | b0749ef0 | diverged | 4 | Any `cue-sheet-changed` reloads the sheet (no JS name match against the event) |
| `src/components/CueOverlay.tsx`, `.css`, `CueClipOverlay.tsx`, `.css`, `src/hooks/useCueImagePreload.ts` | `src/cues/…`, `src/hooks/useCueImagePreload.ts` | b0749ef0 | copied | 4 | Unchanged. Both draw over the Now Playing art (the clip too: on the desktop it covers the whole view). Cut `CueSheetInfoModal` (the sheet's details) for now |
| `src/playback/positionStore.ts`, `src/utils/reducedMotion.ts` | same | b0749ef0 | copied | 4 | `positionStore` unchanged, fed at 4 Hz by mobile's `usePositionFeed.ts` while cues show. `reducedMotion` only `isReducedMotion` (OS preference) |
| `src/waveform/types.ts`, `pluginProvider.ts`, `providers.ts` | same | b0749ef0 | diverged | 4 | `providers.ts`: the lookups alone (cut `WAVEFORM_PROVIDERS`, ffmpeg, Web Audio, the engine capture). Test copied without those (`waveformProviders.test.ts`) |
| `src/hooks/useWaveform.ts`, `usePlugins.ts` (`waveformBridge`) | `src/waveform/useWaveform.ts`, `bridge.ts` | b0749ef0 | diverged | 4 | Cache, then lookups; no share (`waveforms.onShare` is denied), no capture. Facts: the queue entry plus the library's album artist and codec |
| `src/components/WaveformSeekBar.tsx`, `src/utils/seekRepaint.ts` | `src/waveform/WaveformSeekBar.tsx`, `src/utils/seekRepaint.ts` | b0749ef0 | copied | 4 | Unchanged; drawn under Now Playing's slider, which stays for touch. `seekRepaint` test copied |
| `src/utils/uiContext.ts`, `src/hooks/useUiContext.ts` | `src/plugins/uiContext.ts`, `uiContextStore.ts` | b0749ef0 | diverged | 4 | `uiContext.ts` unchanged (its `View` a string). The hook is rewritten as a store fed from the shell's page stack, for `api.ui.getContext` and `ui.onContextChanged` |
| `.github/workflows/release.yml` | `.github/workflows/release.yml` | ce2ca650 | diverged | 4 | Same shape (draft → test + build → publish; hyphenated tags are prereleases). One Android build instead of tauri-action; the APK is uploaded to the draft by id. `scripts/changelog.mjs` is a small rewrite of the desktop's |
| `scripts/bump.mjs`, `scripts/lib/version.mjs` (+ `.d.mts`) | same | b0749ef0 | diverged | 4 | `bump.mjs` keeps the desktop's steps that apply (auto next version, CI checks, version files + `cargo update --workspace`, the bundled-plugin check, `--autocommit`, stable from `main` only); cut libmpv, the site, screenshots, the code count and the smoke reminder. Refuses a dirty tree and stages only the version files (the desktop runs `git add -A`). `version.mjs` unchanged, test copied (`src/__tests__/bumpVersion.test.ts`) |

## Bundled plugins

| Source | Mobile path | Version | Notes |
| --- | --- | --- | --- |
| `F:\code\viboplr\viboplr-community-plugin` (`manifest.json`, `index.js`) | `src-tauri/bundled-plugins/community/` | 1.15.0 (75e8ac8) | Byte-identical to the v1.15.0 release's `community.zip` (`signature.sig` not bundled). 1.15.0 adds the shared history and the same likes on every device: mobile serves `library.getHistoryPlaysPage` / `recordHistoryPlaysBatch` and `library.listLikes` / `applyLikes`, and the phone's plays reach the plugin with their own start time (`played_at`). Continuity as in 1.14.0: `playback.getQueue` / `isPlaying` served, `playback.onQueueChanged` answers `NOT_YET_ON_MOBILE` (the plugin catches it). Compiled into the core (`plugins.rs` `BUNDLED`); an installed update in `<app data>/plugins/community/` takes precedence |
| `F:\code\viboplr\ViboPLR\src-tauri\plugins\artwork` (`manifest.json`, `index.js`) | `src-tauri/bundled-plugins/artwork/` | 1.1.2 (e608db8b) | The desktop's built-in Artwork plugin, unchanged: artist photos and album covers (TheAudioDB, Deezer, iTunes, MusicBrainz) for `src/art/entityImages.ts`. No release feed: it updates with the app. Its `assistant` tools are denied on mobile |

Not copied: `db/control_query.rs`, `db/publish_servers.rs`, `db/image_failures.rs`, `scanner.rs`, `tag_writer.rs`, `mpv_engine/`, `control_api.rs`, `plugin_programs/`, and everything window-, update- or MCP-related.

## TypeScript (`src/`)

| Desktop path | Mobile path | Commit | Status | Milestone | Notes |
| --- | --- | --- | --- | --- | --- |
| `src/queueEntry.ts` | `src/queueEntry.ts` | d0c97b9e | planned | 2 | |
| `src/likeKeys.ts` | `src/likeKeys.ts` | d0c97b9e | planned | 2 | |
| `src/utils/normalize.ts` | `src/utils/normalize.ts` | b0749ef0 | copied | 4 | Unchanged, test copied. Only `cueSheet.ts` uses it so far (`sameCueSong`, which mobile doesn't call). Pinned to Rust by the `loose-title-key.json` fixture once `looseTitleKey` is used |
| `src/utils/radioOptions.ts` | `src/utils/radioOptions.ts` | d0c97b9e | planned | 2 | |
| `src/utils/scrobblers.ts` | `src/utils/scrobblers.ts` | b0749ef0 | copied | 3 | Unchanged, test copied (`src/__tests__/scrobblers.test.ts`). Mobile's delivery is `src/plugins/scrobble.ts`; settings and statuses in localStorage |
| `src/utils.ts` (`shouldScrobble` only) | `plugins/tauri-plugin-vibo-player/android/src/main/java/PlayCounter.kt` (`ScrobbleRule`), `src/queue/rules.ts` (`countThresholdSecs`) | d0c97b9e | diverged | 2 | Ported to Kotlin, where the service counts real listening time against it; the TS copy only places Now Playing's mark. Keep the rule identical in both |
| `src/utils/historyView.ts` | `src/history/historyView.ts` | d0c97b9e | copied | 2 | Only the tabs, ranges, `rangeSinceTs` and `playsLabel`; cut the persisted settings and `historyQueueTrack`. Adds `playedAgo`. Tests copied to match (`src/__tests__/historyView.test.ts`) |
| `src/hooks/useQueue.ts` | `src/queue/rules.ts`, `src-tauri/src/queue.rs` | d0c97b9e | diverged | 2 | Rules only: play-next position, repeat cycle, shuffle with the current first, index shifts on remove and move. The service holds the whole queue and is the authority; the core mirrors it (`queue.rs`) and the webview renders the mirror. Plugin tracks, loading plays, thumbs, play sessions and history are not ported |
| `src/queueNav.ts` | `src/queue/queueNav.ts` | d0c97b9e | copied | 2 | Unchanged; test copied (`src/__tests__/queueNav.test.ts`) |
| `src/utils/radioSeedCooldown.ts` | `src/radio/radioSeedCooldown.ts` | d0c97b9e | copied | 2 | Unchanged; test copied (`src/__tests__/radioSeedCooldown.test.ts`). Persisted in localStorage |
| `src/pluginWorker/host.ts` | `src/pluginWorker/host.ts` | d0c97b9e | planned | 3 | |
| `src/pluginWorker/runtime.ts` | `src/pluginWorker/runtime.ts` | d0c97b9e | planned | 3 | |
| `src/pluginWorker/rpc.ts` | `src/pluginWorker/rpc.ts` | d0c97b9e | planned | 3 | |
| `src/pluginWorker/permissions.ts` | `src/pluginWorker/permissions.ts` | d0c97b9e | planned | 3 | Add the mobile deny list |
| `src/types/plugin.ts` | `src/types/plugin.ts` | d0c97b9e | planned | 3 | |
| `src/types/contextMenu.ts` | `src/types/contextMenu.ts` | d0c97b9e | planned | 3 | |

`src/hooks/usePlugins.ts` is **not** copied: the mobile plugin host is written fresh against the API subset in the design doc.

## Back to desktop

Fixes made here that the desktop also needs. Port them by hand, then strike them through.

| Date | Mobile file | Fix | Desktop status |
| --- | --- | --- | --- |
| 2026-12-12 | `src-tauri/src/db/collections.rs` (cut on mobile) | `delete_tracks_under_dir` misses forward-slash paths on Windows: a `rel_dir` with no separator ("Album") falls back to `MAIN_SEPARATOR` (`\`), so `test_delete_tracks_under_dir_is_folder_scoped` fails on Windows at d0c97b9e. Pick the separator from the stored paths, or match both | Open |
| 2026-12-12 | `package.json` | The desktop runs the `tauri` crate 2.13.0 against `@tauri-apps/api` / `cli` 2.12.x. `tauri android build` refuses that mismatch; mobile moved its npm packages to ~2.13.0 | Open |
| 2026-12-12 | `src-tauri/src/db/tracks.rs` (`get_tracks` by album) | No disc number is synced or stored, and album tracks sort by `track_number, title`, so a multi-disc album interleaves its discs (1-1, 2-1, 1-2, …) in the album view and the queue. Store `disc_number` at sync (Subsonic `discNumber`, Jellyfin `ParentIndexNumber`) and order by disc, then track | Open |
| 2026-12-14 | `src/plugins/scrobble.ts` | A play reaches a scrobbler plugin long after it counted on mobile (the webview is paused in the background), but `QueueTrack` has no start time, so Community dates it "now minus the current position". Mobile passes `played_at` (unix seconds); the plugin contract (`types/plugin.ts`) should document it and Community (and Last.fm) prefer it when present | Open |
| 2026-12-13 | `src-tauri/src/db/tests.rs` | `test_pick_radio_seeds_familiar_pool_favours_liked_and_played_within_it` is flaky: the four plays of `fav` fall in the history's 30-second dedup window, so only one counts. The expectation is about 300 of 400 draws, not the ~343 the comment says, and the `> 280` bound is about 2σ away (failed here at 276/400, and failed the v0.4.0 release run at 278/400). `test_pick_radio_seeds_discovery_pool_leans_toward_artists_the_user_plays_and_likes` has the same fault (its 20 plays land as 5) but still passes. Fixed here 2026-12-16 with a `record_spaced_plays` helper that inserts the extra plays an hour apart; now ~345/400. Port the helper and both call sites | Open |
