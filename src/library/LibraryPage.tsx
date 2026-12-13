import { useState } from "react";
import { flushReports, historyPlayCount, pendingReports } from "../history/api";
import { playsLabel } from "../history/historyView";
import { useNav, type Page } from "../nav";
import { HeartIcon, HistoryIcon, SearchIcon } from "../ui/icons";
import { likedTracks, useLikesChanged } from "../likes/api";
import { searchKind } from "./api";
import { AlbumShelf, Status, useLoad } from "./Lists";

type Browse = Extract<Page, { kind: "browse" }>;
const BROWSE: Browse[] = [
  { kind: "browse", title: "Artists", entity: "artists" },
  { kind: "browse", title: "Albums", entity: "albums" },
  { kind: "browse", title: "Songs", entity: "tracks", mediaType: "audio" },
  { kind: "browse", title: "Videos", entity: "tracks", mediaType: "video" },
  { kind: "browse", title: "Genres", entity: "tags" },
];

/** The Library tab: search on top, then ways to browse the whole library. */
export function LibraryPage() {
  const nav = useNav();
  const totals = useLoad(
    () => Promise.all([searchKind({ entity: "tracks", limit: 1 }), searchKind({ entity: "albums", limit: 1 })]),
    "library totals",
    [],
  );
  const recent = useLoad(() => searchKind({ entity: "albums", sort: "added", sortDir: "desc", limit: 12 }), "recently added albums", []);
  const tracks = totals.data?.[0].total ?? null;

  return (
    <section>
      <div className="page-head">
        <h1>Library</h1>
      </div>
      <div className="pad-x">
        <button className="field" onClick={() => nav.push({ kind: "search" })}>
          <SearchIcon size={20} />
          <span>Search your library</span>
        </button>
        {tracks != null && (
          <p className="hint field-note">
            {tracks.toLocaleString()} tracks · {totals.data![1].total.toLocaleString()} albums · works offline
          </p>
        )}
      </div>
      {tracks === 0 ? (
        <div className="empty-card">
          <p>Your library is empty. Add a Subsonic or Jellyfin server to sync it to this phone.</p>
          <button onClick={() => nav.push({ kind: "settings" })}>Add a server</button>
        </div>
      ) : (
        <>
          <HistoryRow />
          <h2 className="section-title">Browse</h2>
          <div className="chips wrap">
            {BROWSE.map((b) => (
              <button key={b.title} className="chip big" onClick={() => nav.push(b)}>
                {b.title}
              </button>
            ))}
          </div>
          <h2 className="section-title">Recently added</h2>
          <Status error={recent.error} loading={!recent.data && !recent.error} empty={false} />
          {recent.data?.albums && <AlbumShelf albums={recent.data.albums} />}
        </>
      )}
    </section>
  );
}

/** History: how many plays it holds, and the server play reports still
 *  waiting to be sent (only while reporting is on), with a Retry. */
function HistoryRow() {
  const nav = useNav();
  const plays = useLoad(historyPlayCount, "history play count", []);
  const [pendingKey, setPendingKey] = useState(0);
  const pending = useLoad(pendingReports, "waiting play reports", [pendingKey]);
  const [retrying, setRetrying] = useState(false);

  async function retry() {
    setRetrying(true);
    try {
      await flushReports();
      // The sends run in the background; look again once they've had a moment.
      await new Promise((r) => setTimeout(r, 2000));
    } catch (e) {
      console.error("retrying the play reports failed", e);
    } finally {
      setRetrying(false);
      setPendingKey((k) => k + 1);
    }
  }

  const waiting = pending.data ?? 0;
  return (
    <ul className="list yours">
      <LikedRow />
      <li className="item-with-action">
        <button className="item" onClick={() => nav.push({ kind: "history" })}>
          <span className="item-art icon-art">
            <HistoryIcon />
          </span>
          <span className="item-text">
            <span className="item-title">History</span>
            {waiting > 0 ? (
              <span className="hint warn">
                {waiting} {waiting === 1 ? "play" : "plays"} waiting to send to your server
              </span>
            ) : (
              <span className="hint">{plays.error ? "Couldn't read the history" : plays.data != null ? playsLabel(plays.data) : " "}</span>
            )}
          </span>
        </button>
        {waiting > 0 && (
          <button className="secondary small-btn" disabled={retrying} onClick={() => void retry()}>
            {retrying ? "Sending…" : "Retry"}
          </button>
        )}
      </li>
    </ul>
  );
}

function LikedRow() {
  const nav = useNav();
  const [tick, setTick] = useState(0);
  useLikesChanged(() => setTick((t) => t + 1), []);
  const liked = useLoad(() => likedTracks(), "liked songs", [tick]);
  const n = liked.data?.length;
  return (
    <li>
      <button className="item" onClick={() => nav.push({ kind: "liked" })}>
        <span className="item-art icon-art liked-art">
          <HeartIcon filled />
        </span>
        <span className="item-text">
          <span className="item-title">Liked songs</span>
          <span className="hint">{liked.error ? "Couldn't read your likes" : n == null ? " " : `${n} ${n === 1 ? "song" : "songs"}`}</span>
        </span>
      </button>
    </li>
  );
}
