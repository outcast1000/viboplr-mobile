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

export function setTrackLike(song: SongRef, liked: boolean): Promise<number> {
  return invoke<number>("set_entity_like_state", {
    kind: "track",
    entity: { title: song.title, artistName: song.artist, albumTitle: song.album ?? null, durationSecs: song.durationSecs ?? null, source: null },
    likeState: liked ? 1 : 0,
  });
}

export async function trackLiked(song: SongRef): Promise<boolean> {
  const [state] = await invoke<number[]>("get_track_like_states", { tracks: [{ title: song.title, artistName: song.artist }] });
  return state === 1;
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

/** Whether `song` is liked, kept current; null while unknown. */
export function useTrackLiked(song: SongRef | null): boolean | null {
  const [liked, setLiked] = useState<boolean | null>(null);
  const key = song ? `${song.title}\u0000${song.artist ?? ""}` : "";
  const [tick, setTick] = useState(0);
  useLikesChanged(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    if (!song) {
      setLiked(null);
      return;
    }
    trackLiked(song)
      .then((l) => live && setLiked(l))
      .catch((e) => console.error(`reading the like of "${song.title}" failed`, e));
    return () => {
      live = false;
    };
  }, [key, tick]);
  return liked;
}
