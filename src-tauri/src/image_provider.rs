// Copied from ViboPLR src-tauri/src/image_provider/mod.rs @ d0c97b9e; trimmed for mobile.
//
// Only the built-in provider ids, which the copied schema seeds into
// `image_providers`. The resolvers themselves are not copied: mobile fetches
// server art directly, and folder/embedded art does not exist for server tracks.

/// Sidecar image in the media folder (`cover.jpg` and friends).
pub const CORE_FOLDER: &str = "core:folder";
/// Artwork embedded in the audio file's tags.
pub const CORE_EMBEDDED: &str = "core:embedded";
/// The cover (album) or picture (artist) from the Subsonic/Navidrome or
/// Jellyfin server the entity lives on.
pub const CORE_SERVER: &str = "core:server";

/// The built-in image providers, seeded into `image_providers` as ordinary rows
/// so they sit in the same user-orderable chain as plugin providers — see the
/// `is_core_provider` note below for why they need a reserved id prefix.
///
/// Priorities are deliberately below the 100-step scale the Settings UI writes
/// (`(index + 1) * 100`), so seeding into an existing profile lands these ahead
/// of every plugin row instead of colliding with one. Folder art leads because
/// it is the higher-resolution, easier-to-fix copy and is what the folder-art
/// conventions assume; embedded follows, which is where it effectively sat
/// before it became reorderable at all. The server's own cover follows them
/// (a server album has no local folder or file, so for it this is first) and
/// still leads every online provider. Its artist row seeds the same way: after
/// a folder's artist image, ahead of the online photo sources (an artist the
/// server doesn't have answers at once, from the database).
pub const CORE_IMAGE_PROVIDERS: &[(&str, &str, i64)] = &[
    (CORE_FOLDER, "album", 10),
    (CORE_FOLDER, "artist", 10),
    (CORE_EMBEDDED, "album", 20),
    (CORE_SERVER, "album", 30),
    (CORE_SERVER, "artist", 30),
];

/// Is this provider id one of the built-ins?
///
/// The `core:` prefix is load-bearing in three places that all walk the
/// `image_providers` table by `plugin_id`: `sync_image_providers` must not
/// deactivate or delete these rows when reconciling against the installed
/// plugin list, the Settings UI must not filter them out for having no
/// manifest, and the resolver must run them natively instead of asking the
/// plugin bridge for a plugin that doesn't exist. A plugin id can never collide
/// with it — plugin ids come from manifests and `:` is not a legal character.
pub fn is_core_provider(plugin_id: &str) -> bool {
    plugin_id.starts_with("core:")
}
