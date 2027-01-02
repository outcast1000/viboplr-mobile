import { invoke } from "@tauri-apps/api/core";
import type { QueueMode, QueueView } from "./types";

export const queueGet = () => invoke<QueueView>("queue_get");

let plays = 0;
/** Changes each time the user starts something or picks what to start: what was
 *  picked earlier and is still being looked up is then dropped, never played
 *  over it. */
export const playMark = () => plays;
/** The user picked something that is looked up before it plays: its mark. */
export const pickMark = () => ++plays;
const played = <T,>(asked: Promise<T>): Promise<T> => {
  plays++;
  return asked;
};

export const queuePlay = (trackIds: number[], startIndex: number, startMs?: number) =>
  played(invoke<{ view: QueueView; leftOut: number }>("queue_play", { trackIds, startIndex, startMs: startMs ?? null }));
/** A live station, as the core plays it (`queue.rs` `Station`). */
export interface Station {
  title: string;
  url: string;
  imageUrl: string | null;
}
export const queuePlayStations = (stations: Station[], startIndex: number) =>
  played(invoke<QueueView>("queue_play_stations", { stations, startIndex }));
export const queueInsert = (trackIds: number[], position?: number) =>
  invoke<QueueView>("queue_insert", { trackIds, position: position ?? null });
export const queueRemove = (keys: string[]) => invoke<QueueView>("queue_remove", { keys });
export const queueMove = (from: number, to: number) => invoke<QueueView>("queue_move", { from, to });
export const queuePlayAt = (key: string) => played(invoke<void>("queue_play_at", { key }));
export const queueSetMode = (mode: QueueMode) => invoke<QueueView>("queue_set_mode", { mode });
export const queueRandomize = (order: number[]) => invoke<QueueView>("queue_randomize", { order });
export const playerControl = (action: string, positionMs?: number) =>
  invoke<void>("player_control", { action, positionMs: positionMs ?? null });

/** A cover through the core's `vibo-art` scheme (art.rs): the server's own
 *  URL carries the credential and never reaches the webview. Android and
 *  Windows webviews spell a custom scheme as `http://<scheme>.localhost`. */
export type ArtSubject = "track" | "album" | "artist";
/** Bumped when covers the webview already cached (a day, see art.rs) must be
 *  asked for again: 2 = Navidrome placeholders are no longer covers; 3 = an
 *  artist's picture is a plugin's photo, not an album cover. */
const ART_VERSION = 3;

/** `reload` > 0 asks again for a picture found since the last load (entityImages.ts). */
export function artUrl(trackId: number, px: 128 | 512 | 1024, subject: ArtSubject = "track", reload = 0): string {
  const path = `${subject}/${trackId}/${px}?v=${ART_VERSION}${reload ? `&r=${reload}` : ""}`;
  return /Android|Windows/.test(navigator.userAgent) ? `http://vibo-art.localhost/${path}` : `vibo-art://localhost/${path}`;
}
