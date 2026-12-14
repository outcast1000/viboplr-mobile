// Stand-ins for the desktop types src/types/plugin.ts names (ViboPLR
// src/types/index.ts, utils/storyboard.ts, utils/scrobblers.ts,
// waveform/types.ts, utils/uiContext.ts, utils/libraryImport.ts). Mobile
// doesn't copy those modules; plugins see the same JSON either way, so these
// are kept loose until a mobile host method needs a shape exactly.

/** A library track as plugins receive it (desktop `Track`). */
export interface Track {
  id: number;
  path: string;
  title: string;
  artist_id: number | null;
  artist_name: string | null;
  album_id: number | null;
  album_title: string | null;
  year: number | null;
  track_number: number | null;
  duration_secs: number | null;
  format: string | null;
  file_size: number | null;
  collection_id: number | null;
  collection_name: string | null;
  liked: number;
  youtube_url: string | null;
  added_at: number | null;
  modified_at: number | null;
  relative_path: string | null;
  [key: string]: unknown;
}
export type QueueTrack = Track & Record<string, unknown>;
export type HistoryEntry = Record<string, unknown>;
export type HistoryPlayLite = Record<string, unknown>;
export type HistoryMostPlayed = Record<string, unknown>;
export type Storyboard = Record<string, unknown>;
export type ScrobbleReport = Record<string, unknown>;
export type TrackAudioFacts = Record<string, unknown>;
export type UiContext = Record<string, unknown>;
export type ImportFileRequest = Record<string, unknown>;
export type ImportFileResult = Record<string, unknown>;
export type ImportPlan = Record<string, unknown>;
export type ImportPlanRequest = Record<string, unknown>;
export type LibraryTrackQuery = Record<string, unknown>;
