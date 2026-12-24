/** The desktop's queue modes (`src/types.ts` `QueueMode`). */
export type QueueMode = "normal" | "repeat-all" | "repeat-one";

/** One queue entry, as the core's mirror of the service holds it (`queue.rs` `Entry`). */
export interface QueueEntry {
  /** Unique in the queue; the service's media id. */
  key: string;
  trackId: number;
  title: string;
  artist: string | null;
  album: string | null;
  durationSecs: number | null;
  /** An internet radio station, not a song: `title` is its name and `trackId` 0. */
  live: boolean;
  /** A station's logo. */
  imageUrl: string | null;
  /** A station's stream address; absent for a song. */
  stationUrl?: string;
}

/** `queue_get` / the `queue-changed` event (`queue.rs` `QueueView`). */
export interface QueueView {
  entries: QueueEntry[];
  /** Last index the service reported, or the restored one. -1 when empty. */
  index: number;
  mode: QueueMode;
  /** Resume position of the restored entry while the service doesn't hold the queue. */
  positionMs: number;
  /** Whether the service holds this queue (false after a restart, until play). */
  inService: boolean;
}
