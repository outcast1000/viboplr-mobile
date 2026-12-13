import { invoke } from "@tauri-apps/api/core";

/** The fields every track-shaped history row carries (models.rs). */
interface TrackFields {
  display_title: string;
  display_artist: string | null;
  display_album: string | null;
  /** The matching library copy; null for a play with none (it can't be played). */
  display_track_id: number | null;
  display_duration_secs: number | null;
  display_media_type: string | null;
}

export interface HistoryEntry extends TrackFields {
  id: number;
  history_track_id: number;
  played_at: number;
  play_count: number;
}

export interface HistoryMostPlayed extends TrackFields {
  history_track_id: number;
  play_count: number;
  rank: number;
  last_played_at: number | null;
}

export interface HistoryArtistStats {
  history_artist_id: number;
  play_count: number;
  track_count: number;
  display_name: string;
  rank: number;
  last_played_at: number | null;
}

export interface HistoryPage<T> {
  rows: T[];
  total: number;
}

export interface PageQuery {
  sinceTs: number | null;
  /** The moment the first page was read, passed again for every later page. */
  asOf: number | null;
  offset: number;
  limit: number;
}

const page = <T>(command: string, q: PageQuery) =>
  invoke<HistoryPage<T>>(command, { query: null, sinceTs: q.sinceTs, asOf: q.asOf, sortChain: null, offset: q.offset, limit: q.limit });

export const historyRecentPage = (q: PageQuery) => page<HistoryEntry>("history_recent_page", q);
export const historyTracksPage = (q: PageQuery) => page<HistoryMostPlayed>("history_tracks_page", q);
export const historyArtistsPage = (q: PageQuery) => page<HistoryArtistStats>("history_artists_page", q);
export const historyPlayCount = () => invoke<number>("get_history_play_count");
export const pendingReports = () => invoke<number>("plays_pending_reports");
export const flushReports = () => invoke<void>("plays_flush_reports");
