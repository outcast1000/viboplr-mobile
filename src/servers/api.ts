import { invoke } from "@tauri-apps/api/core";

export type ServerKind = "subsonic" | "jellyfin";

export interface DetectedServer {
  kind: ServerKind;
  product: string;
  version: string | null;
  server_name: string | null;
}

/** One row of `list_servers` (a desktop `Collection` plus counts). */
export interface ServerSummary {
  id: number;
  kind: ServerKind;
  name: string;
  url: string | null;
  username: string | null;
  last_synced_at: number | null;
  last_sync_duration_secs: number | null;
  last_sync_error: string | null;
  server_flavor: string | null;
  enabled: boolean;
  track_count: number;
  video_count: number;
  syncing: boolean;
}

/** Payload of the `sync-progress` event (desktop `SyncProgress`). */
export interface SyncProgress {
  collection: string;
  synced: number;
  total: number;
  collection_id: number;
}

export const detectServer = (url: string) => invoke<DetectedServer>("detect_media_server", { url });

export const addServer = (args: {
  kind: ServerKind;
  name: string;
  url: string;
  username: string;
  password: string;
}) => invoke<ServerSummary>("add_server", args);

export const listServers = () => invoke<ServerSummary[]>("list_servers");

export const resyncServer = (collectionId: number) => invoke<void>("resync_server", { collectionId });

export const removeServer = (collectionId: number) => invoke<void>("remove_server", { collectionId });
