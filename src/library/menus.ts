import { setTrackLike, trackLiked, type SongRef } from "../likes/api";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { showMenu } from "../ui/menu";
import { events } from "../plugins/events";
import { pluginMenuItems, type PluginMenuEntry } from "../plugins/host";
import { useRadio } from "../radio/radio";
import { albumById, albumTracks, artistById, type Album } from "./api";

/** A plugin item's id in the sheet: never one of the app's own. */
const menuId = (e: PluginMenuEntry) => `plugin:${e.pluginId}:${e.itemId}`;

/** A track as a menu needs it: what to queue, the song its like belongs to,
 *  and where "Go to album / artist" lead (null: not in the library). */
export interface MenuTrack extends SongRef {
  trackId: number | null;
  albumId?: number | null;
  artistId?: number | null;
}

/** The long-press / More menu of a track and of an album. Every action that
 *  fails says so in a notice (feedback rule). */
export function useMenus() {
  const nav = useNav();
  const playback = usePlayback();
  const startRadio = useRadio();

  const fail = (what: string, e: unknown) => {
    console.error(`${what} failed`, e);
    playback.showNotice({ kind: "error", text: `${what} failed: ${e instanceof Error ? e.message : String(e)}` });
  };

  /** A plugin's item, picked: its `contextMenu.onAction` handler gets the
   *  target the desktop gives it (types/plugin.ts PluginContextMenuTarget). */
  const pluginItem = (entries: PluginMenuEntry[], choice: string | null, target: Record<string, unknown>): boolean => {
    const entry = entries.find((e) => menuId(e) === choice);
    if (!entry) return false;
    events.runMenuAction(entry.pluginId, entry.itemId, target).catch((e) => fail(`${entry.pluginName}: "${entry.label}"`, e));
    return true;
  };

  async function track(t: MenuTrack) {
    let liked = false;
    try {
      liked = await trackLiked(t);
    } catch (e) {
      console.error(`reading the like of "${t.title}" for its menu failed`, e);
    }
    const plugins = pluginMenuItems("track");
    let choice: string | null;
    try {
      choice = await showMenu(t.title, [t.artist, t.album].filter(Boolean).join(" · ") || null, [
        { id: "next", label: "Play next", disabled: t.trackId == null },
        { id: "queue", label: "Add to queue", disabled: t.trackId == null },
        { id: "radio", label: "Start radio" },
        { id: "like", label: liked ? "Remove from Liked songs" : "Add to Liked songs" },
        { id: "album", label: "Go to album", disabled: t.albumId == null },
        { id: "artist", label: "Go to artist", disabled: t.artistId == null },
        ...plugins.map((e) => ({ id: menuId(e), label: e.label })),
      ]);
    } catch (e) {
      return fail("Opening the menu", e);
    }
    const trackTarget: Record<string, unknown> = { kind: "track", title: t.title };
    if (t.trackId != null) trackTarget.trackId = t.trackId;
    if (t.artist) trackTarget.artistName = t.artist;
    if (t.album) trackTarget.albumTitle = t.album;
    if (t.albumId != null) trackTarget.albumId = t.albumId;
    if (t.artistId != null) trackTarget.artistId = t.artistId;
    if (pluginItem(plugins, choice, trackTarget)) return;
    try {
      switch (choice) {
        case "next":
          return await playback.playNext([t.trackId!]);
        case "queue":
          return await playback.addToQueue([t.trackId!]);
        case "radio":
          await startRadio(t);
          return;
        case "like":
          await setTrackLike(t, !liked);
          return playback.showNotice({ kind: "info", text: liked ? "Removed from Liked songs" : "Added to Liked songs" });
        case "album": {
          const a = await albumById(t.albumId!);
          if (a) nav.push({ kind: "album", album: a });
          else playback.showNotice({ kind: "error", text: "That album is no longer in the library." });
          return;
        }
        case "artist": {
          const a = await artistById(t.artistId!);
          if (a) nav.push({ kind: "artist", artist: a });
          else playback.showNotice({ kind: "error", text: "That artist is no longer in the library." });
          return;
        }
      }
    } catch (e) {
      fail(`"${choice}" on "${t.title}"`, e);
    }
  }

  async function album(a: Album) {
    const plugins = pluginMenuItems("album");
    let choice: string | null;
    try {
      choice = await showMenu(a.title, [a.artist_name, a.year].filter(Boolean).join(" · ") || null, [
        { id: "play", label: "Play" },
        { id: "next", label: "Play next" },
        { id: "queue", label: "Add to queue" },
        { id: "artist", label: "Go to artist", disabled: a.artist_id == null },
        ...plugins.map((e) => ({ id: menuId(e), label: e.label })),
      ]);
    } catch (e) {
      return fail("Opening the menu", e);
    }
    if (!choice) return;
    const albumTarget: Record<string, unknown> = { kind: "album", albumId: a.id, albumTitle: a.title };
    if (a.artist_name) albumTarget.artistName = a.artist_name;
    if (a.artist_id != null) albumTarget.artistId = a.artist_id;
    if (pluginItem(plugins, choice, albumTarget)) return;
    try {
      if (choice === "artist") {
        const ar = await artistById(a.artist_id!);
        if (ar) nav.push({ kind: "artist", artist: ar });
        else playback.showNotice({ kind: "error", text: "That artist is no longer in the library." });
        return;
      }
      const ids = (await albumTracks(a.id)).map((t) => t.id);
      if (choice === "play") await playback.play(ids, 0);
      else if (choice === "next") await playback.playNext(ids);
      else if (choice === "queue") await playback.addToQueue(ids);
    } catch (e) {
      fail(`"${choice}" on "${a.title}"`, e);
    }
  }

  return { track, album };
}


