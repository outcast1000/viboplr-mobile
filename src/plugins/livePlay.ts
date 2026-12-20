// `playback.playTracks` for the one plugin that may play (mobileRules.ts
// GRANTS, Live Radio). It plays two things: live stations from their own
// address, and songs known by name ("Songs heard"), which are looked for in
// the user's library. Anything else is a playback source, which mobile denies.

import { invoke } from "@tauri-apps/api/core";
import type { Station } from "../queue/api";
import { unsupported } from "./mobileRules";

/** The player, as far as this needs it (PlayerContext). */
export interface PluginPlayer {
  playStations: (stations: Station[], startIndex: number) => Promise<void>;
  play: (trackIds: number[], startIndex: number) => Promise<void>;
  showNotice: (n: { kind: "error" | "info"; text: string }) => void;
}

interface PluginTrackLike {
  path?: unknown;
  title?: unknown;
  artist_name?: unknown;
  image_url?: unknown;
  is_live?: unknown;
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** A plugin's track as a station, or null when it isn't one. Pure — tested. */
export function toStation(track: unknown): Station | null {
  const t = (track ?? {}) as PluginTrackLike;
  const url = text(t.path);
  if (t.is_live !== true || !/^https?:\/\/[^/]/i.test(url)) return null;
  return { title: text(t.title) || url, url, imageUrl: text(t.image_url) || null };
}

export async function playPluginTracks(player: PluginPlayer, tracks: unknown, startIndex: unknown): Promise<void> {
  if (!Array.isArray(tracks) || tracks.length === 0) throw new TypeError("playback.playTracks needs a list of tracks");
  const start = Math.max(0, Math.floor(Number(startIndex) || 0));
  const stations = tracks.map(toStation);
  if (stations.every((s): s is Station => s != null)) return player.playStations(stations, start);

  const songs = tracks as PluginTrackLike[];
  if (songs.some((t) => text(t?.path) || t?.is_live)) throw unsupported("playback.playTracks with anything but live stations or songs by name");
  // By name, through the core's folded match.
  const found = await Promise.all(
    songs.map(async (t) => {
      const title = text(t?.title);
      if (!title) return null;
      const hits = await invoke<{ id: number }[]>("find_tracks_by_metadata", { title, artistName: text(t.artist_name) || null, albumName: null });
      return hits[0]?.id ?? null;
    }),
  );
  const ids = found.filter((id): id is number => id != null);
  if (ids.length === 0) {
    const what = songs.length === 1 ? `“${text(songs[0].title)}” isn't` : "None of these songs are";
    player.showNotice({ kind: "info", text: `${what} in your library.` });
    return;
  }
  await player.play(ids, 0);
}
