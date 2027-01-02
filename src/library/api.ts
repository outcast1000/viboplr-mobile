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
  artist_id: number | null;
  artist_name: string | null;
  album_id: number | null;
  album_title: string | null;
  track_number: number | null;
  duration_secs: number | null;
  media_type: "audio" | "video";
  collection_name: string | null;
  /** 1 liked, -1 disliked, 0 neither (mirrored from the likes store). */
  liked: number;
}

export const browseArtists = (offset = 0, limit = 500) => invoke<Artist[]>("browse_artists", { offset, limit });
export const browseAlbums = (artistId: number | null, offset = 0, limit = 500) =>
  invoke<Album[]>("browse_albums", { artistId, offset, limit });
export const albumTracks = (albumId: number) => invoke<Track[]>("album_tracks", { albumId });

export interface Tag {
  id: number;
  name: string;
  track_count: number;
  liked: number;
}

/** The entity that leads a search's results (`library::pick_top`). */
export type TopResult = { kind: "artist"; id: number } | { kind: "album"; id: number } | { kind: "track"; id: number };

export interface SearchResults {
  artists: Artist[];
  albums: Album[];
  tracks: Track[];
  top: TopResult | null;
}

export type Entity = "tracks" | "albums" | "artists" | "tags";
export type MediaType = "audio" | "video";

export interface KindPage {
  tracks: Track[] | null;
  albums: Album[] | null;
  artists: Artist[] | null;
  tags: Tag[] | null;
  /** Every row the query matches, not just this page's. */
  total: number;
}

export interface KindQuery {
  query?: string;
  entity: Entity;
  mediaType?: MediaType;
  /** A desktop sort field: `name`, `added`, `year`, `random`… */
  sort?: string;
  sortDir?: "asc" | "desc";
  offset?: number;
  limit?: number;
}

export const searchLibrary = (query: string) => invoke<SearchResults>("search_library", { query });
export const searchKind = (q: KindQuery) =>
  invoke<KindPage>("search_kind", {
    query: q.query ?? "",
    entity: q.entity,
    mediaType: q.mediaType ?? null,
    sort: q.sort ?? null,
    sortDir: q.sortDir ?? null,
    offset: q.offset ?? 0,
    limit: q.limit ?? 100,
  });
export const tagTracks = (tagId: number) => invoke<Track[]>("tag_tracks", { tagId });
/** Tracks by their names, through the core's folded match. */
export const findTracks = (title: string, artistName?: string | null, albumName?: string | null) =>
  invoke<Track[]>("find_tracks_by_metadata", { title, artistName: artistName ?? null, albumName: albumName ?? null });
export const albumById = (albumId: number) => invoke<Album | null>("album_by_id", { albumId });
export const artistById = (artistId: number) => invoke<Artist | null>("artist_by_id", { artistId });

export function formatDuration(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs) || secs <= 0) return "";
  const s = Math.round(secs);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
