import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

/** What a like is stored by: the song (folded title + artist, in the core). */
export interface SongRef {
  title: string;
  artist: string | null;
  album?: string | null;
  durationSecs?: number | null;
}

export interface LikedTrack {
  name: string;
  artist_name: string | null;
  album_title: string | null;
  /** The library copy; null when no server has the song any more. */
  track_id: number | null;
  duration_secs: number | null;
  media_type: string | null;
}

export const LIKES_EVENT = "entity-likes-changed";

/** 1 liked, -1 disliked, 0 neither: the same three states as the desktop. */
export type LikeState = -1 | 0 | 1;

const asState = (n: number | undefined): LikeState => (n === 1 ? 1 : n === -1 ? -1 : 0);

export function setTrackLikeState(song: SongRef, state: LikeState): Promise<number> {
  return invoke<number>("set_entity_like_state", {
    kind: "track",
    entity: { title: song.title, artistName: song.artist, albumTitle: song.album ?? null, durationSecs: song.durationSecs ?? null, source: null },
    likeState: state,
  });
}

export const setTrackLike = (song: SongRef, liked: boolean) => setTrackLikeState(song, liked ? 1 : 0);

export async function trackLikeState(song: SongRef): Promise<LikeState> {
  const [state] = await invoke<number[]>("get_track_like_states", { tracks: [{ title: song.title, artistName: song.artist }] });
  return asState(state);
}

/** An album, artist or tag, as its like is keyed (name + artist). */
export interface EntityRef {
  kind: "album" | "artist" | "tag";
  name: string;
  artist?: string | null;
}

export async function entityLikeState(e: EntityRef): Promise<LikeState> {
  return asState(await invoke<number>("get_entity_like_state", { kind: e.kind, title: e.name, artistName: e.artist ?? null }));
}

export function setEntityLikeState(e: EntityRef, state: LikeState): Promise<number> {
  return invoke<number>("set_entity_like_state", {
    kind: e.kind,
    entity: { title: e.name, artistName: e.artist ?? null, albumTitle: e.kind === "album" ? e.name : null, durationSecs: null, source: null },
    likeState: state,
  });
}

/** The like and dislike entries of a menu, for the current state. Liking a
 *  disliked thing (or the reverse) replaces it, as on the desktop. */
export function likeMenuItems(state: LikeState, liked: string): { id: string; label: string }[] {
  return [
    { id: "like", label: state === 1 ? `Remove from ${liked}` : `Add to ${liked}` },
    { id: "dislike", label: state === -1 ? "Remove dislike" : "Dislike" },
  ];
}

/** What picking `choice` ("like" / "dislike") from `likeMenuItems` sets, and
 *  the notice that says so; null for any other choice. */
export function likeChoice(state: LikeState, choice: string | null, liked: string): { next: LikeState; notice: string } | null {
  if (choice === "like") return state === 1 ? { next: 0, notice: `Removed from ${liked}` } : { next: 1, notice: `Added to ${liked}` };
  if (choice === "dislike") return state === -1 ? { next: 0, notice: "Dislike removed" } : { next: -1, notice: "Disliked. Radio and mixes leave it out" };
  return null;
}

export const likedTracks = (limit?: number) => invoke<LikedTrack[]>("liked_tracks", { limit: limit ?? null });

/** Calls `onChange` whenever any like changes (here or from a menu). */
export function useLikesChanged(onChange: () => void, deps: unknown[]) {
  useEffect(() => {
    const off = listen(LIKES_EVENT, () => onChange());
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten likes failed", e));
    };
  }, deps);
}

/** `song`'s like state, kept current; null while unknown. */
export function useTrackLikeState(song: SongRef | null): LikeState | null {
  const [state, setState] = useState<LikeState | null>(null);
  const key = song ? `${song.title}\u0000${song.artist ?? ""}` : "";
  const [tick, setTick] = useState(0);
  useLikesChanged(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    if (!song) {
      setState(null);
      return;
    }
    trackLikeState(song)
      .then((l) => live && setState(l))
      .catch((e) => console.error(`reading the like of "${song.title}" failed`, e));
    return () => {
      live = false;
    };
  }, [key, tick]);
  return state;
}
