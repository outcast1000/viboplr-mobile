# Upstream (desktop) files

Files copied from the Vibo desktop app (`F:\code\viboplr\ViboPLR`, GitHub `outcast1000/viboplr`), and the desktop commit each copy matches. Use this to port desktop fixes into the copies deliberately.

**Baseline:** `d0c97b9eab5af852d1dd98eb25408e4a151570c2` (v1.0.127-beta.2, 2026-12-09). Nothing has been copied yet.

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
| `src-tauri/src/subsonic.rs` | `src-tauri/src/subsonic.rs` | d0c97b9e | planned | 1 | Needs `error_chain`, `media_server` |
| `src-tauri/src/jellyfin.rs` | `src-tauri/src/jellyfin.rs` | d0c97b9e | planned | 1 | Replace `scanner` and `commands` calls with local helpers |
| `src-tauri/src/media_server.rs` | `src-tauri/src/media_server.rs` | d0c97b9e | planned | 1 | |
| `src-tauri/src/server_detect.rs` | `src-tauri/src/server_detect.rs` | d0c97b9e | planned | 1 | Needs `user_url` |
| `src-tauri/src/user_url.rs` | `src-tauri/src/user_url.rs` | d0c97b9e | planned | 1 | |
| `src-tauri/src/error_chain.rs` | `src-tauri/src/error_chain.rs` | d0c97b9e | planned | 1 | |
| `src-tauri/src/sync.rs` | `src-tauri/src/sync.rs` | d0c97b9e | planned | 1 | Subsonic sync; replace `scanner` helpers |
| `src-tauri/src/placeholder_names.rs` | `src-tauri/src/placeholder_names.rs` | d0c97b9e | planned | 1 | As is |
| `src-tauri/src/models.rs` | `src-tauri/src/models.rs` | d0c97b9e | planned | 1 | Cut local-scan and download types |
| `src-tauri/src/db/mod.rs` | `src-tauri/src/db/mod.rs` | d0c97b9e | planned | 1 | Cut `timing`, `image_provider` hooks; local collection kinds |
| `src-tauri/src/db/tracks.rs` | `src-tauri/src/db/tracks.rs` | d0c97b9e | planned | 1 | |
| `src-tauri/src/db/albums.rs` | `src-tauri/src/db/albums.rs` | d0c97b9e | planned | 1 | |
| `src-tauri/src/db/artists.rs` | `src-tauri/src/db/artists.rs` | d0c97b9e | planned | 1 | |
| `src-tauri/src/db/collections.rs` | `src-tauri/src/db/collections.rs` | d0c97b9e | planned | 1 | Server collections only |
| `src-tauri/src/db/search.rs` | `src-tauri/src/db/search.rs` | d0c97b9e | planned | 2 | |
| `src-tauri/src/db/tags.rs` | `src-tauri/src/db/tags.rs` | d0c97b9e | planned | 2 | |
| `src-tauri/src/db/likes.rs` | `src-tauri/src/db/likes.rs` | d0c97b9e | planned | 2 | |
| `src-tauri/src/db/history.rs` | `src-tauri/src/db/history.rs` | d0c97b9e | planned | 2 | Radio lives here; cut `scanner` use |
| `src-tauri/src/db/mixes.rs` | `src-tauri/src/db/mixes.rs` | d0c97b9e | planned | 2 | |
| `src-tauri/src/db/auto_playlists.rs` | `src-tauri/src/db/auto_playlists.rs` | d0c97b9e | planned | 2 | |
| `src-tauri/src/db/playlists.rs` | `src-tauri/src/db/playlists.rs` | d0c97b9e | planned | 2 | |
| `src-tauri/src/main_playlist.rs` | `src-tauri/src/main_playlist.rs` | d0c97b9e | planned | 2 | Cut `video_frames`, image-provider calls |
| `src-tauri/src/db/plugin_storage.rs` | `src-tauri/src/db/plugin_storage.rs` | d0c97b9e | planned | 3 | |
| `src-tauri/src/db/providers.rs` | `src-tauri/src/db/providers.rs` | d0c97b9e | planned | 3 | |
| `src-tauri/src/plugin_worker.rs` | `src-tauri/src/plugin_worker.rs` | d0c97b9e | planned | 3 | Worker CSP + `NetworkScope` redirect check |
| `src-tauri/plugin-worker-csp.txt` | `src-tauri/plugin-worker-csp.txt` | d0c97b9e | planned | 3 | |
| `src-tauri/src/plugin_signing.rs` | `src-tauri/src/plugin_signing.rs` | d0c97b9e | planned | 3 | First-party key only |
| `src-tauri/src/cue_sheets.rs` | `src-tauri/src/cue_sheets.rs` | d0c97b9e | planned | 3 | Community `cues.*` |
| `src-tauri/src/db/tests.rs` | `src-tauri/src/db/tests.rs` | d0c97b9e | planned | 1–2 | Only the tests for copied queries |

Not copied: `db/control_query.rs`, `db/publish_servers.rs`, `db/image_failures.rs`, `scanner.rs`, `tag_writer.rs`, `mpv_engine/`, `control_api.rs`, `plugin_programs/`, and everything window-, update- or MCP-related.

## TypeScript (`src/`)

| Desktop path | Mobile path | Commit | Status | Milestone | Notes |
| --- | --- | --- | --- | --- | --- |
| `src/queueEntry.ts` | `src/queueEntry.ts` | d0c97b9e | planned | 2 | |
| `src/likeKeys.ts` | `src/likeKeys.ts` | d0c97b9e | planned | 2 | |
| `src/utils/normalize.ts` | `src/utils/normalize.ts` | d0c97b9e | planned | 2 | Pinned to Rust by `loose-title-key.json` fixture: copy both |
| `src/utils/radioOptions.ts` | `src/utils/radioOptions.ts` | d0c97b9e | planned | 2 | |
| `src/utils/scrobblers.ts` | `src/utils/scrobblers.ts` | d0c97b9e | planned | 2 | |
| `src/utils.ts` (`shouldScrobble` only) | Kotlin player service | d0c97b9e | planned | 1 | Ported to Kotlin; keep the rule identical |
| `src/hooks/useQueue.ts` | `src/queue/` | d0c97b9e | planned | 2 | Logic only, rewritten as a store |
| `src/pluginWorker/host.ts` | `src/pluginWorker/host.ts` | d0c97b9e | planned | 3 | |
| `src/pluginWorker/runtime.ts` | `src/pluginWorker/runtime.ts` | d0c97b9e | planned | 3 | |
| `src/pluginWorker/rpc.ts` | `src/pluginWorker/rpc.ts` | d0c97b9e | planned | 3 | |
| `src/pluginWorker/permissions.ts` | `src/pluginWorker/permissions.ts` | d0c97b9e | planned | 3 | Add the mobile deny list |
| `src/types/plugin.ts` | `src/types/plugin.ts` | d0c97b9e | planned | 3 | |
| `src/types/informationTypes.ts` | `src/types/informationTypes.ts` | d0c97b9e | planned | 3 | |
| `src/types/contextMenu.ts` | `src/types/contextMenu.ts` | d0c97b9e | planned | 3 | |

`src/hooks/usePlugins.ts` is **not** copied: the mobile plugin host is written fresh against the API subset in the design doc.

## Back to desktop

Fixes made here that the desktop also needs. Port them by hand, then strike them through.

| Date | Mobile file | Fix | Desktop status |
| --- | --- | --- | --- |
