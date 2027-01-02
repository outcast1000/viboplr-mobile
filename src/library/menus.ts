import {
  entityLikeState,
  likeChoice,
  likeMenuItems,
  setEntityLikeState,
  setTrackLikeState,
  trackLikeState,
  type EntityRef,
  type LikeState,
  type SongRef,
} from "../likes/api";
import { airMenuItems, airPage, creditedArtist, wholeArtist } from "../liveRadio/api";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { showMenu, waitOn } from "../ui/menu";
import { events } from "../plugins/events";
import { pluginMenuItems, type PluginMenuEntry } from "../plugins/host";
import { useRadio } from "../radio/radio";
import { albumById, albumTracks, artistById, findTracks, type Album, type Artist, type Track } from "./api";
import { addDownloads, albumDownloadState, downloadStates, removeDownloads, unfinishedIds, type TrackDownload } from "../downloads/api";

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

  /** `anchor`: the pressed element, which shows a spinner if the reads
   *  before the sheet take a while (`waitOn`). `locate`: the caller has
   *  only an id it kept and the names (the queue), so the library's row is
   *  looked up; without one the sheet is that of a song not in the library. */
  async function track(given: MenuTrack, anchor?: Element | null, { locate = false } = {}) {
    let t = given;
    const [liked, kept, row] = await waitOn(anchor, () =>
      Promise.all([
        trackLikeState(t).catch((e): LikeState => {
          console.error(`reading the like of "${t.title}" for its menu failed`, e);
          return 0;
        }),
        t.trackId == null
          ? Promise.resolve(undefined)
          : downloadStates([t.trackId])
              .then((m) => m.get(t.trackId!))
              .catch((e): TrackDownload | undefined => {
                console.error(`reading the download state of "${t.title}" for its menu failed`, e);
                return undefined;
              }),
        locate ? trackRow(t) : undefined,
      ]),
    );
    if (locate) t = { ...t, trackId: row?.id ?? null, albumId: row?.album_id, artistId: row?.artist_id };
    const download = t.trackId == null ? undefined : kept;
    const plugins = pluginMenuItems("track");
    const onAir = creditedArtist(t.artist);
    let choice: string | null;
    try {
      choice = await showMenu(t.title, [t.artist, t.album].filter(Boolean).join(" · ") || null, [
        { id: "next", label: "Play next", disabled: t.trackId == null },
        { id: "queue", label: "Add to queue", disabled: t.trackId == null },
        { id: "radio", label: "Start radio" },
        ...likeMenuItems(liked, "Liked songs"),
        downloadItem(download, t.trackId == null),
        { id: "album", label: "Go to album", disabled: t.albumId == null },
        { id: "artist", label: "Go to artist", disabled: t.artistId == null },
        ...airMenuItems(onAir),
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
        case "dislike": {
          const c = likeChoice(liked, choice, "Liked songs")!;
          await setTrackLikeState(t, c.next);
          return playback.showNotice({ kind: "info", text: c.notice });
        }
        case "download":
          await addDownloads([t.trackId!]);
          return playback.showNotice({ kind: "info", text: `Downloading "${t.title}"` });
        case "undownload":
          await removeDownloads([t.trackId!]);
          return playback.showNotice({ kind: "info", text: download?.state === "done" ? "Download removed" : "Download cancelled" });
        case "on-air":
          return nav.push(airPage(onAir!));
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

  /** The library's row of a track known by its id and names. By both: an id
   *  the queue kept may be gone, or another song's since. */
  async function trackRow(t: MenuTrack): Promise<Track | undefined> {
    try {
      return (await findTracks(t.title, t.artist, t.album)).find((r) => r.id === t.trackId);
    } catch (e) {
      console.error(`finding "${t.title}" in the library for its menu failed`, e);
      return undefined;
    }
  }

  async function album(a: Album, anchor?: Element | null) {
    const plugins = pluginMenuItems("album");
    const ref: EntityRef = { kind: "album", name: a.title, artist: a.artist_name };
    const [liked, { ids, offline, unfinished }] = await waitOn(anchor, () =>
      Promise.all([
        readEntityLike(ref),
        (async (): Promise<{ ids: number[] | null; offline: ReturnType<typeof albumDownloadState>; unfinished: number[] }> => {
          try {
            const trackIds = (await albumTracks(a.id)).map((t) => t.id);
            const states = await downloadStates(trackIds);
            return { ids: trackIds, offline: albumDownloadState(trackIds, states), unfinished: unfinishedIds(trackIds, states) };
          } catch (e) {
            console.error(`reading the tracks of "${a.title}" for its menu failed`, e);
            return { ids: null, offline: "none", unfinished: [] };
          }
        })(),
      ]),
    );
    let choice: string | null;
    try {
      choice = await showMenu(a.title, [a.artist_name, a.year].filter(Boolean).join(" · ") || null, [
        { id: "play", label: "Play" },
        { id: "next", label: "Play next" },
        { id: "queue", label: "Add to queue" },
        offline === "done" || offline === "active"
          ? { id: "undownload", label: offline === "done" ? "Remove download" : "Cancel download" }
          : { id: "download", label: "Download", disabled: ids == null },
        ...likeMenuItems(liked, "Liked albums"),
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
      const c = likeChoice(liked, choice, "Liked albums");
      if (c) {
        await setEntityLikeState(ref, c.next);
        return playback.showNotice({ kind: "info", text: c.notice });
      }
      if (choice === "artist") {
        const ar = await artistById(a.artist_id!);
        if (ar) nav.push({ kind: "artist", artist: ar });
        else playback.showNotice({ kind: "error", text: "That artist is no longer in the library." });
        return;
      }
      const tracks = ids ?? (await albumTracks(a.id)).map((t) => t.id);
      if (choice === "play") await playback.play(tracks, 0);
      else if (choice === "next") await playback.playNext(tracks);
      else if (choice === "queue") await playback.addToQueue(tracks);
      else if (choice === "download") {
        const n = await addDownloads(tracks);
        playback.showNotice({ kind: "info", text: n > 0 ? `Downloading ${n} ${n === 1 ? "song" : "songs"} of "${a.title}"` : `"${a.title}" is already downloaded` });
      } else if (choice === "undownload") {
        // Cancelling leaves the songs already downloaded.
        await removeDownloads(offline === "done" ? tracks : unfinished);
        playback.showNotice({ kind: "info", text: offline === "done" ? "Download removed" : "Download cancelled" });
      }
    } catch (e) {
      fail(`"${choice}" on "${a.title}"`, e);
    }
  }

  /** An album's or artist's like state for its menu; neither when it can't be read (logged). */
  async function readEntityLike(ref: EntityRef): Promise<LikeState> {
    try {
      return await entityLikeState(ref);
    } catch (e) {
      console.error(`reading the like of ${ref.kind} "${ref.name}" for its menu failed`, e);
      return 0;
    }
  }

  async function artist(a: Artist, anchor?: Element | null) {
    const plugins = pluginMenuItems("artist");
    const ref: EntityRef = { kind: "artist", name: a.name };
    const onAir = wholeArtist(a.name);
    const liked = await waitOn(anchor, () => readEntityLike(ref));
    let choice: string | null;
    try {
      choice = await showMenu(a.name, null, [
        ...likeMenuItems(liked, "Liked artists"),
        ...airMenuItems(onAir),
        ...plugins.map((e) => ({ id: menuId(e), label: e.label })),
      ]);
    } catch (e) {
      return fail("Opening the menu", e);
    }
    if (!choice) return;
    if (choice === "on-air") return nav.push(airPage(onAir!));
    if (pluginItem(plugins, choice, { kind: "artist", artistId: a.id, artistName: a.name })) return;
    try {
      const c = likeChoice(liked, choice, "Liked artists");
      if (c) {
        await setEntityLikeState(ref, c.next);
        return playback.showNotice({ kind: "info", text: c.notice });
      }
    } catch (e) {
      fail(`"${choice}" on "${a.name}"`, e);
    }
  }

  return { track, album, artist };
}



/** The track menu's download entry for its current state. */
function downloadItem(d: TrackDownload | undefined, notInLibrary: boolean) {
  switch (d?.state) {
    case "done":
      return { id: "undownload", label: "Remove download" };
    case "queued":
    case "downloading":
      return { id: "undownload", label: "Cancel download" };
    case "failed":
      return { id: "download", label: "Try the download again" };
    default:
      return { id: "download", label: "Download", disabled: notInLibrary };
  }
}
