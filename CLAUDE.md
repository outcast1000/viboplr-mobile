# CLAUDE.md

Guidance for Claude Code in this repository.

## What this is

**Vibo Mobile**: an Android app that plays music and video from the user's own **Subsonic** (Navidrome, Gonic, Airsonic) and **Jellyfin** servers, with information plugins and the **Community** plugin built in, and live internet radio for anyone, server or not. It is the mobile companion to the Vibo desktop app, whose source is at `F:\code\viboplr\ViboPLR` (read it freely; never edit it from here unless asked).

- **Design doc:** https://claude.ai/artifact/CsDHWPcksVAuu9NeSc6Gxs. Read it before starting a milestone. When code and doc disagree, ask which one is right.
- **Stack:** Tauri 2 (Android target), Rust core, React + TypeScript UI, a Kotlin Tauri plugin for playback (Media3 / ExoPlayer).

## Owner decisions (do not re-litigate)

- **Android first.** iOS is a later decision. Avoid Android-only choices where they cost nothing.
- **Servers, and live radio.** No local music folders, no tag writing, no file deletion, no plugin playback sources but one: the bundled **Live Radio** plugin plays internet stations (2026-12-20), because most users have no server of their own. Home leads with it while there is no server. The only downloads are offline copies of the user's own server files.
- **Plugins are information only**, plus the **Community plugin, pre-installed** (bundled in the APK, self-updating from its release feed). Source: `F:\code\viboplr\viboplr-community-plugin`. Also bundled: the desktop's built-in **Artwork**, **Lyrics** and **Last.fm** plugins, and **Live Radio** (`outcast1000/viboplr-live-radio`) (`src-tauri/bundled-plugins/`); Last.fm and Live Radio self-update from their own feeds like Community.
- **Deny what won't work.** A plugin's non-information parts (`streamResolvers`, `downloadProviders`, `searchProviders`, `autoContinue`, `sidebarItems`, `visualizers`, `webSearchProviders`, `contextImageProviders`, `assistant`) and permissions are denied. The denied permissions, in the desktop's vocabulary (`src/pluginWorker/permissions.ts`): `programs:run` and `exec:<binary>` (no helper programs), `env:<NAME>` (no environment; the one exception, as on the desktop, is `env:LASTFM_API_KEY` and `env:LASTFM_API_SECRET`, compiled in at build time for the bundled Last.fm plugin), `files:read`, `files:trash` and `lyrics:files` (no local files: no tag reading, no deletion, no lyrics written into files), `playback:control` (the queue is the user's), `browse:<host>` (no hidden browser windows), `assistant:host` (no assistant or MCP). `lyrics:write` itself stays allowed: lyrics go to Vibo's own store. Every denial fails loudly with the error code `UNSUPPORTED_ON_MOBILE` and the name of what was denied. **Never a silent no-op, never a stub returning empty results**: an empty answer reads as a working feature that found nothing. The plugin's information parts still run (Last.fm, Google and DuckDuckGo all mix both kinds). **The one exception** is by plugin id, in `src/plugins/mobileRules.ts` `GRANTS`: `live-radio` gets `sidebarItems`, `searchProviders`, `playback:control`, `playback.playTracks` and `search.onQuery`, and may play only live http(s) stations and songs found in the user's library (`src/plugins/livePlay.ts`). Don't widen it to another plugin without the owner.
- **Copy, don't share.** Desktop code is copied into this repo, not moved into a shared crate. Every copied file is listed in `UPSTREAM.md` with the desktop commit it came from.
- **Playback lives in the native service**, not the webview (Android pauses a backgrounded webview's JS). The service owns the upcoming-track window, the position, the scrobble threshold and the play journal. When the webview resumes, it catches up from the service, never the other way round.

## Rules carried over from the desktop app

- **Native menus only:** long-press opens a native bottom sheet, never a JS/CSS popover.
- **Error logging:** every `catch` logs with `console.error` (or `log::error!` in Rust), with context. No empty catches.
- **Feedback:** anything that hits the network, writes to disk or takes over 500 ms shows feedback; failures are visible to the user.
- **Modals** never close on an outside tap; the user dismisses them explicitly.
- **Scrobble rule:** a track counts once played for half its length or 4 minutes, whichever comes first, and only if it is 30 s or longer (desktop `shouldScrobble`, `src/utils.ts`).
- **Track matching by metadata** goes through the backend's folded match (`find_track_by_metadata` semantics), never a JS string comparison.
- **Likes** belong to the song (folded title + artist), stored in the local likes store, as on the desktop.

## Copying from the desktop

1. Copy the file from `F:\code\viboplr\ViboPLR` at the commit recorded in `UPSTREAM.md` (or a newer one; then update its row).
2. Trim it to what mobile needs; replace desktop-only dependencies (`scanner`, `commands`, `timing`, `image_provider`, `video_frames`) with small local helpers.
3. Add a header comment: `// Copied from ViboPLR <path> @ <short commit>; trimmed for mobile.`
4. Update the file's row in `UPSTREAM.md` (status, commit, notes on what was cut).
5. Bring the matching tests along where they exist (`db/tests.rs`, `src/__tests__/*`).

A fix to a copied file that the desktop also needs: note it under "Back to desktop" in `UPSTREAM.md`. Don't edit the desktop repo unless asked.

## Milestones (see the design doc for detail)

1. **Prove the stack** (done): Tauri 2 Android build with the copied Rust core; add a server; sync into SQLite; browse; Media3 service plays a queue with the screen off. Gate: 1 hour of playback with the screen off.
2. **Daily listening** (done): queue, Now Playing, search, likes, history, radio, Home shelves, scrobble journal, server play reports.
3. **Plugins and Community** (surfaces built; GitHub sign-in end to end still needs a real account to confirm): worker plugin host with the mobile API subset, Community pre-installed and self-updating, information tabs and lyrics, long-press items, Now Playing lines, plays and likes to plugins, plugin settings screens, GitHub sign-in via `viboplr://` deep link. Not yet: playlists and mixtapes.
4. **Offline and first release:** downloads (built: tracks and albums, original or MP3 320, Wi-Fi only unless allowed), mobile data quality, cue sheets on Now Playing (built), shared waveforms (built: Community lookups only, the phone computes none), signed APK.

## Git

- Trunk-based: work on `main`.
- **Never commit or push without an explicit ask.**

## Build & run

Prerequisites (Windows): Android Studio with SDK, Platform-Tools, Build-Tools, Command-line Tools and NDK; `JAVA_HOME` = Android Studio's JBR (JDK 17); `ANDROID_HOME`, `NDK_HOME` set; `rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`.

On this machine: `JAVA_HOME=F:\Android\jdk-21` (JDK 21 works), `ANDROID_HOME=F:\Android\Sdk`, `NDK_HOME=F:\Android\Sdk\ndk\29.0.14206865`. They are user env vars; a shell started before they were set must export them itself.

- `npm install`: always with `package-lock.json` present. A fresh resolve without it trips an npm 11 peer-resolution crash (`reading 'edgesOut'`); if that happens, `npm install --legacy-peer-deps` once to write the lockfile, then plain `npm install`.
- `npm run android:dev`: live-reload on a device or emulator.
- `npx tauri android build --debug --apk --target aarch64 --target x86_64`: debug APK at `src-tauri/gen/android/app/build/outputs/apk/universal/debug/`. The first Rust build takes about 8 minutes.
- `npx tauri android build --apk --target aarch64`: signed release APK at `src-tauri/gen/android/app/build/outputs/apk/universal/release/`. Signing reads `src-tauri/gen/android/keystore.properties` (`storeFile`, `keyAlias`, `password`; gitignored, never commit it). On this machine the key is `F:\Android\keys\vibo-mobile-release.jks`, with a copy of its properties beside it. Without the file the release APK comes out unsigned. Set `LASTFM_API_KEY` and `LASTFM_API_SECRET` in the build's environment (CI: repo secrets of those names) or the bundled Last.fm plugin has no key.
- Emulator: AVD `vibo_pixel` (Pixel 8, API 36, x86_64, Google APIs) in `F:\Android\avd` (user env `ANDROID_AVD_HOME`). `emulator -avd vibo_pixel`, then `adb install -r <apk>`. `emulator` and `adb` come from the user `PATH` (`F:\Android\Sdk\emulator`, `F:\Android\Sdk\platform-tools`); a shell started before those were set needs them itself: `$env:ANDROID_AVD_HOME = "F:\Android\avd"; F:\Android\Sdk\emulator\emulator.exe -avd vibo_pixel`.
- `npm test` (vitest), `npm run test:rust` (cargo test, host target).
- Plugins: `src/pluginWorker/` is the desktop's worker runtime, copied unchanged; `src/plugins/` is mobile's host (`api.ts` builds the API from the permission table: served, `UNSUPPORTED_ON_MOBILE`, or `NOT_YET_ON_MOBILE`). The Community plugin is bundled from `src-tauri/bundled-plugins/community/`; refresh it from `F:\code\viboplr\viboplr-community-plugin` and update its row in `UPSTREAM.md`. It also updates itself from its release feed (`plugin_update.rs`): only a release signed by Vibo's plugin key installs (`plugin_signing.rs`), into `<app data>/plugins/<id>/`, which loads while it is newer than the bundled copy.
- Cue sheets and waveforms: `cue_sheets.rs` (copied) is the store and `cues.rs` its commands; plugins write sheets through `api.cues` (`src/cues/cueOps.ts`), and Now Playing draws cards or a clip over the art (`src/cues/`), timed by `src/playback/usePositionFeed.ts`. Waveforms come only from plugins' `waveforms.onLookup` (`src/waveform/`), cached by `waveforms.rs`; `waveforms.onShare` is denied.
- Live radio: a station is a queue entry with `live` (`queue_play_stations`, `trackId` 0), never a song: no seek, length, download, play count, scrobble, cue sheet or waveform. `LiveStation.kt` reconnects it (pause disconnects, play rejoins live; about ten minutes of tries after a drop, three tries if it never played) and keeps the stream titles heard while the webview is paused (`player_state` `heard`), which `PluginHost.tsx` hands to `playback.onStreamTitle` once each. Hearts, lyrics and info tabs go to the song parsed from the title (`src/utils/liveStream.ts` `onAir`). The app's side (Home shelf, Search) is `src/liveRadio/`; the plugin's own screen is `src/plugins/PluginViewPage.tsx`.
- Downloads: `downloads.rs` is the queue, the worker and the commands (`downloads_*`); files in `<app data>/downloads/<collection id>/`, indexed by the track's server URI in `downloads/index.json`, settings in the core's plugin-storage row. `queue.rs` plays the local file in place of the stream (`downloads::local_url`); plays are still reported. The worker asks the player plugin for the network (`getNetwork`: connected, metered) and waits for Wi-Fi unless mobile data is allowed. It runs in the app process: a download left when Android ends the process carries on at the next start. The webview side is `src/downloads/`.
- Information: `information.rs` is the store (`info_*`, as on the desktop) and the "Your server" lyrics; `src/plugins/information.ts` syncs the plugins' types and asks providers; `src/info/` draws the tabs (album, artist, Now Playing), lyrics and Now Playing lines. Plays for plugins wait in the core's outbox (`plays.rs`) until the webview runs (`src/plugins/scrobble.ts`).
- "Tell me about this song" (Now Playing and the playback notification): `Narrator.kt` in the player plugin speaks over the music with Android's text-to-speech, ducking it through audio focus; Greek names go to the phone's Greek voice (`SpeechParts.kt`), or in Latin letters to the English one. What it says comes from `src-tauri/src/narration.rs` over JNI, not from the plugins (their webview is paused with the screen off): Last.fm's text on the song, else the album, else the artist, else what the information store has saved. It needs `LASTFM_API_KEY` in the build. The radio host (`RadioHost.kt`; a switch on Now Playing and in Settings, off by default) does it by itself 5 s into each song, not again for a week. Station titles are read the same way in `narration.rs` and `src/utils/liveStream.ts`, pinned by `src-tauri/tests/fixtures/stream-songs.json`.
- Native (Kotlin) Tauri plugins live in `plugins/` as path dependencies: `tauri-plugin-vibo-secrets` (Android Keystore encryption of server credentials), `tauri-plugin-vibo-player` (the Media3 `PlaybackService` and the controller the core drives), `tauri-plugin-vibo-menu` (native bottom sheets) and `tauri-plugin-vibo-update` (installs the app's own update APK through PackageInstaller). None exposes JS commands: the Rust core calls them, and the player's state reaches the webview as the `player-event` app event.
- Background sync: `BackgroundSync.kt` (app module) runs on WorkManager and calls the core over JNI (`src-tauri/src/background.rs`). To try it on the emulator, kill the app with `adb shell run-as com.alex.viboplr.mobile kill <pid>` (a force-stop also cancels its jobs).
- App updates, as on the desktop: `src-tauri/src/app_update.rs` checks `outcast1000/viboplr-mobile`'s GitHub releases (stable skips prereleases; beta, a Settings switch, takes them), downloads the APK and hands it to `tauri-plugin-vibo-update`; the webview side is `src/update/`. Android installs an update only if it is signed with the installed app's key, so a debug build can't update to a release one (the app says so).
- Releasing, as on the desktop: `node scripts/bump.mjs [0.3.1 | 0.3.1-beta.1] [--autocommit [--watch]]` (no version: the next patch, or the next beta number) refuses a dirty tree, runs the typecheck, Rust and TS tests, sets the version in `package.json`, `package-lock.json`, `tauri.conf.json`, `Cargo.toml` and syncs `Cargo.lock`, and warns when the bundled Community plugin is behind its latest release. Without `--autocommit` it prints the commit, tag and push commands; with it, it runs them (stable releases only from `main`). `--watch` (with `--autocommit`) then polls the release run every 15 s, printing each job and step as it changes, and checks the release is published with its APK; it exits non-zero if not (`scripts/lib/watchRelease.mjs`). The pushed tag runs `.github/workflows/release.yml` (draft → tests + signed APK → publish). It needs the repo secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. Pushing is the owner's call, as with any push: `--autocommit` only on the owner's ask.
- App icon: Android's is an adaptive icon in `src-tauri/gen/android/app/src/main/res/` (the brand gradient as `drawable/ic_launcher_background.xml`, the V as `ic_launcher_foreground.xml` and `ic_launcher_monochrome.xml` for themed icons); the PNGs for Android 7 come from `scripts/android-icons.py`. The playback notification's icon is `ic_stat_vibo.xml` in the player plugin. Don't run `npx tauri icon`: it rewrites these with the desktop tile on a white background.
- App id `com.alex.viboplr.mobile`; min SDK 24. `src-tauri/gen/android` is generated by `tauri android init` but checked in, because the player plugin and manifest changes live there.
