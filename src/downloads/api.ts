import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Offline copies of server tracks; the core downloads them (`downloads.rs`). */

export type Quality = "original" | "smaller";
export interface DownloadSettings {
  quality: Quality;
  /** Download on mobile data too; off: Wi-Fi only. */
  mobileData: boolean;
}

export type TrackDownload =
  | { state: "done" }
  | { state: "downloading" }
  | { state: "queued" }
  | { state: "failed"; error: string };

export type DownloadItem = TrackDownload & {
  path: string;
  /** null: no longer in the library (or its server is switched off). */
  trackId: number | null;
  title: string;
  artist: string | null;
  album: string | null;
  bytes: number | null;
};

export interface DownloadsOverview {
  items: DownloadItem[];
  downloaded: number;
  waitingCount: number;
  failed: number;
  totalBytes: number;
  /** Why nothing downloads although some wait. */
  waiting: "wifi" | "offline" | null;
  settings: DownloadSettings;
}

export interface DownloadProgress {
  path: string;
  trackId: number;
  downloaded: number;
  total: number | null;
}

const CHANGED = "downloads-changed";
const PROGRESS = "downloads-progress";

export const addDownloads = (trackIds: number[]) => invoke<number>("downloads_add", { trackIds });
export const removeDownloads = (trackIds: number[]) => invoke<number>("downloads_remove", { trackIds });
export const removeDownloadPaths = (paths: string[]) => invoke<number>("downloads_remove", { paths });
export const clearDownloads = () => invoke<void>("downloads_clear");
export const retryDownloads = () => invoke<number>("downloads_retry");
export const downloadsOverview = () => invoke<DownloadsOverview>("downloads_overview");
export const setDownloadSettings = (settings: DownloadSettings) => invoke<void>("downloads_set_settings", { settings });

export async function downloadStates(trackIds: number[]): Promise<Map<number, TrackDownload>> {
  if (trackIds.length === 0) return new Map();
  const raw = await invoke<Record<string, TrackDownload>>("downloads_states", { trackIds });
  return new Map(Object.entries(raw).map(([id, s]) => [Number(id), s]));
}

/** Calls `onChange` whenever downloads change (added, finished, failed, removed, settings). */
export function useDownloadsChanged(onChange: () => void, deps: unknown[]) {
  useEffect(() => {
    const off = listen(CHANGED, () => onChange());
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten downloads-changed failed", e));
    };
  }, deps);
}

/** The file downloading now, kept current; null when none is. */
export function useDownloadProgress(): DownloadProgress | null {
  const [p, setP] = useState<DownloadProgress | null>(null);
  useEffect(() => {
    const offProgress = listen<DownloadProgress>(PROGRESS, (e) => setP(e.payload));
    // A finished or stopped download ends with a change.
    const offChanged = listen(CHANGED, () => setP(null));
    return () => {
      for (const off of [offProgress, offChanged]) off.then((f) => f()).catch((e) => console.error("unlisten download progress failed", e));
    };
  }, []);
  return p;
}

/** The download state of each of `trackIds`, kept current. */
export function useDownloadStates(trackIds: number[]): Map<number, TrackDownload> {
  const [states, setStates] = useState<Map<number, TrackDownload>>(new Map());
  const [tick, setTick] = useState(0);
  const key = trackIds.join(",");
  useDownloadsChanged(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    downloadStates(trackIds)
      .then((s) => live && setStates(s))
      .catch((e) => console.error("reading download states failed", e));
    return () => {
      live = false;
    };
  }, [key, tick]);
  return states;
}

/** `1.4 GB`, `820 MB`, `12 KB`. */
export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Percent of a progress event, or null when the size is unknown. */
export function progressPercent(p: DownloadProgress | null): number | null {
  if (!p || !p.total) return null;
  return Math.min(99, Math.floor((p.downloaded / p.total) * 100));
}

/** The tracks of a list still on their way (queued, downloading or failed):
 *  what "Cancel download" removes, leaving the finished ones. */
export function unfinishedIds(trackIds: number[], states: Map<number, TrackDownload>): number[] {
  return trackIds.filter((id) => {
    const s = states.get(id)?.state;
    return s != null && s !== "done";
  });
}

/** What a list of tracks' downloads add up to, for an album's button. */
export function albumDownloadState(trackIds: number[], states: Map<number, TrackDownload>): "none" | "partial" | "active" | "done" {
  if (trackIds.length === 0) return "none";
  const s = trackIds.map((id) => states.get(id)?.state);
  if (s.every((x) => x === "done")) return "done";
  if (s.some((x) => x === "queued" || x === "downloading")) return "active";
  if (s.some((x) => x === "done")) return "partial";
  return "none";
}
