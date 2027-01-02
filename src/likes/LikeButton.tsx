import { useState } from "react";
import { usePlayback } from "../player/PlayerContext";
import { HeartIcon, HeartOffIcon } from "../ui/icons";
import { setTrackLikeState, type LikeState, type SongRef } from "./api";

/** A song's heart. `liked` is null while unknown: drawn disabled, in place.
 *  `named`: the label says which song, where several hearts are on screen. */
export function LikeButton({ song, liked, size, named }: { song: SongRef; liked: LikeState | null; size: number; named?: boolean }) {
  const { showNotice } = usePlayback();
  const [liking, setLiking] = useState(false);
  const label = liked === 1 ? "Remove from Liked songs" : liked === -1 ? "Disliked. Remove the dislike" : "Add to Liked songs";
  return (
    <button
      className={liked === 1 ? "icon ghost heart on" : liked === -1 ? "icon ghost heart disliked" : "icon ghost heart"}
      aria-label={named ? `${label}: ${song.title}` : label}
      aria-pressed={liked === 1}
      disabled={liked == null || liking}
      onClick={() => {
        setLiking(true);
        // A disliked song's heart takes the dislike away; it doesn't turn it into a like.
        setTrackLikeState(song, liked === 0 ? 1 : 0)
          .catch((e) => {
            console.error(`liking "${song.title}" failed`, e);
            showNotice({ kind: "error", text: `Saving the like failed: ${String(e)}` });
          })
          .finally(() => setLiking(false));
      }}
    >
      {liked === -1 ? <HeartOffIcon size={size} /> : <HeartIcon size={size} filled={liked === 1} />}
    </button>
  );
}
