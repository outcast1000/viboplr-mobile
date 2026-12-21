import { invoke } from "@tauri-apps/api/core";
import type { Track } from "../library/api";

/** An auto mix (`home.rs`): `kind` is `auto:decade:1990s`, `auto:daily:…`. */
export interface HomeMix {
  id: number;
  name: string;
  kind: string;
  tracks: Track[];
}

export interface TrackMix {
  tag: string | null;
  tracks: Track[];
}

/** The desktop's six Your lists (`home.rs`), in shelf order. */
export interface YourLists {
  latest_additions: Track[];
  most_played_30d: Track[];
  most_played: Track[];
  recently_liked: Track[];
  random_liked: Track[];
  never_played: Track[];
  /** Names of the lists that couldn't be read (each fails apart). */
  failed: string[];
}

export const homeMixes = () => invoke<HomeMix[]>("home_mixes");
export const forgottenMixes = (maxMixes: number, mixSize: number) => invoke<TrackMix[]>("pick_forgotten_mixes", { maxMixes, mixSize });
export const yourLists = (size: number) => invoke<YourLists>("your_lists", { size });

// Copied from ViboPLR src/hooks/useHome.ts @ d0c97b9e (the shelf rules, trimmed).
export const AUTO_DECADE_KIND_PREFIX = "auto:decade:";
export const RADIO_STATION_COUNT = 10;
export const FORGOTTEN_MIX_COUNT = 6;
export const MIX_SIZE = 25;

/** How long Home keeps its picked shelves (Radio, the mixes) before picking anew. */
export const PICKS_TTL_MS = 30 * 60 * 1000;

/** Whether Home, back on screen, picks those shelves again: the library
 *  changed since, or they are old. Otherwise back shows the same tiles. */
export function picksAreStale(last: { at: number; tracks: number }, tracks: number, now: number): boolean {
  return last.tracks !== tracks || now - last.at >= PICKS_TTL_MS;
}
export const YOUR_LISTS_SIZE = 30;

/** Made for you: the auto mixes other than the decades, in the backend's order. */
export function madeForYou(mixes: HomeMix[]): HomeMix[] {
  return mixes.filter((m) => !m.kind.startsWith(AUTO_DECADE_KIND_PREFIX));
}

/** Discover by decade: the decade mixes, oldest decade first. */
export function decades(mixes: HomeMix[]): HomeMix[] {
  const decadeOf = (m: HomeMix) => Number.parseInt(m.kind.slice(AUTO_DECADE_KIND_PREFIX.length), 10);
  return mixes.filter((m) => m.kind.startsWith(AUTO_DECADE_KIND_PREFIX) && Number.isFinite(decadeOf(m))).sort((a, b) => decadeOf(a) - decadeOf(b));
}

export function forgottenMixName(tag: string | null): string {
  return tag ? `Forgotten ${tag}` : "Forgotten favorites mix";
}

export function trackCountLabel(n: number): string {
  return `${n} ${n === 1 ? "track" : "tracks"}`;
}
