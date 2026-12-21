import { useState } from "react";
import { flushReports, historyPlayCount, pendingReports } from "../history/api";
import { playsLabel } from "../history/historyView";
import { useNav, type Page } from "../nav";
import { DownloadIcon, HeartIcon, HistoryIcon } from "../ui/icons";
import { downloadsStatus, useDownloadsOverview } from "../downloads/DownloadsPage";
import { progressPercent, useDownloadProgress } from "../downloads/api";
import { likedTracks, useLikesChanged } from "../likes/api";
import { useLoad } from "../library/Lists";
import { usePageReturns } from "../ui/PageFrame";

type Browse = Extract<Page, { kind: "browse" }>;
const BROWSE: Browse[] = [
  { kind: "browse", title: "Artists", entity: "artists" },
  { kind: "browse", title: "Albums", entity: "albums" },
  { kind: "browse", title: "Songs", entity: "tracks", mediaType: "audio" },
  { kind: "browse", title: "Videos", entity: "tracks", mediaType: "video" },
  { kind: "browse", title: "Genres", entity: "tags" },
];

/** Home's library block (it was the Library tab): ways to browse the whole
 *  library, Liked songs, and History with any play reports still waiting. */
export function LibraryItems() {
  const nav = useNav();
  return (
    <div className="library-items">
      <div className="chips" role="group" aria-label="Browse">
        {BROWSE.map((b) => (
          <button key={b.title} className="chip big" onClick={() => nav.push(b)}>
            {b.title}
          </button>
        ))}
      </div>
      <ul className="list">
        <LikedRow />
        <HistoryRow />
        <DownloadsRow />
      </ul>
    </div>
  );
}

/** History: how many plays it holds, and the server play reports still
 *  waiting to be sent (only while reporting is on), with a Retry. */
function HistoryRow() {
  const nav = useNav();
  const returns = usePageReturns();
  const plays = useLoad(historyPlayCount, "history play count", [returns], true);
  const [pendingKey, setPendingKey] = useState(0);
  const pending = useLoad(pendingReports, "waiting play reports", [pendingKey, returns], true);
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
  );
}

function LikedRow() {
  const nav = useNav();
  const [tick, setTick] = useState(0);
  useLikesChanged(() => setTick((t) => t + 1), []);
  const liked = useLoad(() => likedTracks(), "liked songs", [tick], true);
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

/** Downloads: what is on the phone, or what the downloads are doing. */
function DownloadsRow() {
  const nav = useNav();
  const { data, error } = useDownloadsOverview();
  const progress = useDownloadProgress();
  const status = data ? downloadsStatus(data, progressPercent(progress)) : null;
  return (
    <li>
      <button className="item" onClick={() => nav.push({ kind: "downloads" })}>
        <span className="item-art icon-art">
          <DownloadIcon />
        </span>
        <span className="item-text">
          <span className="item-title">Downloads</span>
          <span className={status?.warn ? "hint warn" : "hint"}>{error ? "Couldn't read the downloads" : (status?.text ?? " ")}</span>
        </span>
      </button>
    </li>
  );
}
