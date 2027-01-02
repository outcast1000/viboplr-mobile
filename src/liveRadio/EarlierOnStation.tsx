// "Earlier on this station" on Now Playing (#31): the last songs before the
// one on the air, with a line where the user tuned in. The core puts the list
// together (src-tauri/src/live_radio/earlier.rs). The block is as tall from
// the first frame as it ever gets: five rows, the line and a note's line (#9).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNav } from "../nav";
import { LikeButton } from "../likes/LikeButton";
import { useTrackLikeState } from "../likes/api";
import { usePlayback } from "../player/PlayerContext";
import { CheckIcon, HeartIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import { formatWhen, radio, type Earlier, type EarlierSong, type Station } from "./api";
import { onHeard, onRadioChanges } from "./hooks";
import { usePlaySong, useSongMenu } from "./RadioPage";

const ROWS = 5;

/** The list for the queue entry it was read for; `error`: the read itself failed. */
interface Read {
  key: string;
  earlier: Earlier | null;
  error: string | null;
}

/** `station` is what the queue plays, `known` the user's copy of it. */
export function EarlierOnStation({ entryKey, station, known }: { entryKey: string; station: Station; known: Station }) {
  const p = usePlayback();
  const nav = useNav();
  const [read, setRead] = useState<Read | null>(null);
  const [trying, setTrying] = useState(false);
  const seq = useRef(0);

  const load = useCallback(
    (retry: boolean) => {
      const mine = ++seq.current;
      if (retry) setTrying(true);
      radio
        .earlier(entryKey, station, retry)
        .then((earlier) => mine === seq.current && setRead({ key: entryKey, earlier, error: null }))
        .catch((e) => {
          console.error(`reading the earlier songs of "${station.name}" failed`, e);
          // What is shown stays.
          if (mine === seq.current) setRead((r) => ({ key: entryKey, earlier: r?.key === entryKey ? r.earlier : null, error: "Couldn't read the earlier songs." }));
        })
        .finally(() => retry && setTrying(false));
    },
    // The station is the one the entry plays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entryKey, station.url],
  );

  // Another song on the air, or its verdict; the user tuned in again.
  const tunedIn = p.state?.mediaId === entryKey ? (p.state.tunedInAt ?? null) : null;
  useEffect(() => load(false), [load, p.onAir, tunedIn]);
  // A verdict that came late, a cleared list; the user's copy of the station;
  // back in the app, whose webview was paused meanwhile.
  useEffect(() => {
    const again = () => load(false);
    const onVisible = () => document.visibilityState === "visible" && again();
    const offs = [onHeard(again), onRadioChanges(again)];
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      offs.forEach((off) => off());
    };
  }, [load]);

  // Another station's list is never shown for this one.
  const shown = read?.key === entryKey ? read : null;
  return (
    <EarlierView
      earlier={shown?.earlier ?? null}
      error={shown?.error ?? null}
      trying={trying}
      onRetry={() => load(true)}
      onSeeAll={() => nav.push({ kind: "station", station: known, played: true })}
    />
  );
}

/** What the note under the list says. */
function noteOf(e: Earlier | null): string | null {
  if (e?.service === "failed") return e.error;
  if (e?.service === "not-followed") return "Only what you heard: this station isn't followed";
  if (e?.service === "not-listed") return "Only what you heard on this station";
  return null;
}

/** The block: `earlier` is null until read. Always the same height (tested). */
export function EarlierView({
  earlier,
  error,
  trying,
  onRetry,
  onSeeAll,
}: {
  earlier: Earlier | null;
  error: string | null;
  trying: boolean;
  onRetry: () => void;
  onSeeAll: () => void;
}) {
  const now = Date.now();
  const loading = !earlier && !error;
  const songs = earlier?.songs ?? [];
  const row = (s: EarlierSong) => <SongRow key={`${s.at}:${s.title}`} song={s} now={now} />;
  const failed = error != null || earlier?.service === "failed";
  const note = error ?? noteOf(earlier);
  const empty = ROWS - songs.length;
  return (
    <section className="earlier" aria-busy={loading}>
      <div className="section-head">
        <h2 className="section-title">Earlier on this station</h2>
        <button className="link" onClick={onSeeAll}>
          See all
        </button>
      </div>
      <ul className="list">
        {songs.filter((s) => s.since).map(row)}
        <li key="tuned-in" className="earlier-line hint">
          {earlier?.tunedIn != null ? <span>Tuned in {formatWhen(earlier.tunedIn, now)}</span> : "\u00a0"}
        </li>
        {songs.filter((s) => !s.since).map(row)}
        {Array.from({ length: empty }, (_, i) => (
          <Blank key={`blank:${i}`}>
            {loading ? (
              <span className="skel skel-bar" style={{ width: `${45 + ((i * 17) % 35)}%` }}>
                {"\u00a0"}
              </span>
            ) : i === 0 && songs.length === 0 && earlier ? (
              <span className="hint">No songs yet</span>
            ) : (
              "\u00a0"
            )}
          </Blank>
        ))}
      </ul>
      <p className={failed ? "earlier-note error" : "earlier-note hint"} role="status">
        <span>{note ?? "\u00a0"}</span>
        {failed && (
          <button className="link" disabled={trying} onClick={onRetry}>
            {trying ? "Trying…" : "Try again"}
          </button>
        )}
      </p>
    </section>
  );
}

function SongRow({ song, now }: { song: EarlierSong; now: number }) {
  const playSong = usePlaySong();
  const songMenu = useSongMenu();
  // Read on its own: the list may be waiting for the radio service.
  const ref = useMemo(() => ({ title: song.title, artist: song.artist }), [song.title, song.artist]);
  const liked = useTrackLikeState(ref) ?? song.like;
  return (
    <li className={song.since ? "item-with-action" : "item-with-action before"}>
      <button className="item" onClick={() => void playSong(song)} {...longPress(() => void songMenu(song))}>
        <span className="item-text">
          <span className="item-title">{song.title}</span>
          <span className="hint">
            {formatWhen(song.at, now)} · {song.inLibrary && <InLibrary />}
            {song.artist}
          </span>
        </span>
      </button>
      <LikeButton song={ref} liked={liked} size={22} named />
    </li>
  );
}

const InLibrary = () => (
  <>
    <span className="in-library" role="img" aria-label="In your library">
      <CheckIcon size={14} />
    </span>{" "}
  </>
);

/** A row with no song in it, as tall as one with. */
function Blank({ children }: { children: ReactNode }) {
  return (
    <li className="item-with-action blank">
      <span className="item">
        <span className="item-text">
          <span className="item-title">{children}</span>
          <span className="hint">{"\u00a0"}</span>
        </span>
      </span>
      <span className="icon" aria-hidden="true">
        <HeartIcon size={22} />
      </span>
    </li>
  );
}
