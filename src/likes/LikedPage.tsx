import { useEffect, useState } from "react";
import { formatDuration } from "../library/api";
import { useMenus } from "../library/menus";
import { Art } from "../player/Art";
import { usePlayback } from "../player/PlayerContext";
import { MoreIcon, PlayIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import { SkeletonRows } from "../ui/Skeleton";
import { likedTracks, useLikesChanged, type LikedTrack } from "./api";

/** Liked songs, newest like first. A like belongs to the song, so one whose
 *  server copy is gone still shows (greyed) and comes back when it does. */
export function LikedPage() {
  const playback = usePlayback();
  const menus = useMenus();
  const [rows, setRows] = useState<LikedTrack[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useLikesChanged(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let live = true;
    likedTracks()
      .then((r) => live && setRows(r))
      .catch((e) => {
        console.error("loading liked songs failed", e);
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [tick]);

  const playable = (rows ?? []).filter((r) => r.track_id != null);
  const current = playback.current?.trackId;

  async function play(row: LikedTrack | null) {
    const ids = playable.map((r) => r.track_id!);
    const start = row ? Math.max(0, playable.indexOf(row)) : 0;
    await playback.play(ids, start);
  }

  return (
    <section>
      <div className="page-head">
        <h1>Liked songs</h1>
        {/* Held in place (disabled) until the list is in, so the heading doesn't grow. */}
        {(!rows || playable.length > 0) && (
          <button className="play-round" aria-label="Play liked songs" disabled={!rows} onClick={() => void play(null)}>
            <PlayIcon size={22} />
          </button>
        )}
      </div>
      {error && <p className="error pad">{error}</p>}
      {!rows && !error && (
        <>
          <p className="hint pad">{"\u00a0"}</p>
          <SkeletonRows />
        </>
      )}
      {rows && rows.length === 0 && (
        <p className="hint pad">No liked songs yet. Tap the heart on Now Playing, or long-press a track and choose Add to Liked songs.</p>
      )}
      {rows && rows.length > 0 && <p className="hint pad">{rows.length} {rows.length === 1 ? "song" : "songs"}</p>}
      <ul className="list">
        {(rows ?? []).map((r, i) => {
          const song = { trackId: r.track_id, title: r.name, artist: r.artist_name, album: r.album_title, durationSecs: r.duration_secs };
          return (
            <li key={`${r.name}\u0000${r.artist_name ?? ""}\u0000${i}`} className="item-with-action">
              <button
                className={r.track_id != null && r.track_id === current ? "item current" : "item"}
                disabled={r.track_id == null}
                onClick={() => void play(r)}
                {...longPress((el) => void menus.track(song, el))}
              >
                <Art trackId={r.track_id} px={128} className="item-art" />
                <span className="item-text">
                  <span className="item-title">{r.name}</span>
                  <span className="hint">
                    {[r.artist_name, r.track_id == null ? "not on your servers" : r.album_title, formatDuration(r.duration_secs)]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </button>
              <button className="icon ghost" aria-label={`More for ${r.name}`} onClick={(e) => void menus.track(song, e.currentTarget)}>
                <MoreIcon size={20} />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
