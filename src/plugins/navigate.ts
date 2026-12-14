// A plugin opening an entity's page (`ui.navigateToEntity`, and
// `ui.requestAction("navigate-to-…")`). The plugins start outside the
// navigation context, so the shell hands its navigator in here.
//
// Names go through the core's folded match (CLAUDE.md: never a JS string
// comparison). Mobile has no song page: a song opens its album's.

import { invoke } from "@tauri-apps/api/core";
import type { Album, Artist, Track } from "../library/api";
import type { Page } from "../nav";
import type { NavigateKind } from "./api";

let push: ((p: Page) => void) | null = null;

/** The shell's `nav.push`, set while it is mounted. */
export function setPluginNavigator(fn: ((p: Page) => void) | null) {
  push = fn;
}

export async function navigateToEntity(
  kind: NavigateKind,
  ref: { name: string; artistName?: string; albumTitle?: string },
): Promise<void> {
  if (!push) throw new Error("the app isn't showing yet");
  const go = push;
  if (kind === "artist") {
    const artist = await invoke<Artist | null>("find_artist_by_name", { name: ref.name });
    if (!artist) throw new Error(`"${ref.name}" isn't in your library`);
    go({ kind: "artist", artist });
    return;
  }
  const albumTitle = kind === "album" ? ref.name : ref.albumTitle;
  if (kind === "track" && !albumTitle) {
    // The song's album, found through the song itself.
    const tracks = await invoke<Track[]>("find_tracks_by_metadata", {
      title: ref.name,
      artistName: ref.artistName ?? null,
      albumName: null,
    });
    const albumId = tracks.find((t) => t.album_id != null)?.album_id;
    const album = albumId != null ? await invoke<Album | null>("album_by_id", { albumId }) : null;
    if (!album) throw new Error(`"${ref.name}" isn't in your library`);
    go({ kind: "album", album });
    return;
  }
  const album = await invoke<Album | null>("find_album_by_name", { title: albumTitle, artistName: ref.artistName ?? null });
  if (!album) throw new Error(`"${albumTitle}" isn't in your library`);
  go({ kind: "album", album });
}
