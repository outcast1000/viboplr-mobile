import { invoke } from "@tauri-apps/api/core";

export interface Artist {
  id: number;
  name: string;
  track_count: number;
  album_count: number;
  liked: number;
}

export interface Album {
  id: number;
  title: string;
  artist_id: number | null;
  artist_name: string | null;
  year: number | null;
  track_count: number;
  liked: number;
}

export interface Track {
  id: number;
  title: string;
  artist_name: string | null;
  album_title: string | null;
  track_number: number | null;
  duration_secs: number | null;
  media_type: "audio" | "video";
  collection_name: string | null;
}

export const browseArtists = (offset = 0, limit = 500) => invoke<Artist[]>("browse_artists", { offset, limit });
export const browseAlbums = (artistId: number | null, offset = 0, limit = 500) =>
  invoke<Album[]>("browse_albums", { artistId, offset, limit });
export const albumTracks = (albumId: number) => invoke<Track[]>("album_tracks", { albumId });
export const playTracks = (trackIds: number[], startIndex: number) =>
  invoke<void>("play_tracks", { trackIds, startIndex });

export function formatDuration(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs) || secs <= 0) return "";
  const s = Math.round(secs);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
