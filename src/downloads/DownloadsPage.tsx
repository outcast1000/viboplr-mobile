import { useEffect, useState } from "react";
import { useNav } from "../nav";
import { Art } from "../player/Art";
import { usePlayback } from "../player/PlayerContext";
import { MoreIcon, PlayIcon } from "../ui/icons";
import { longPress, showMenu } from "../ui/menu";
import { SkeletonRows } from "../ui/Skeleton";
import {
  addDownloads,
  clearDownloads,
  downloadsOverview,
  formatBytes,
  progressPercent,
  removeDownloadPaths,
  retryDownloads,
  useDownloadProgress,
  useDownloadsChanged,
  type DownloadItem,
  type DownloadsOverview,
} from "./api";

/** The overview, kept current; reloads on every change. */
export function useDownloadsOverview(): { data: DownloadsOverview | null; error: string | null } {
  const [data, setData] = useState<DownloadsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useDownloadsChanged(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    downloadsOverview()
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e) => {
        console.error("reading the downloads failed", e);
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [tick]);
  return { data, error };
}

/** One line on what the downloads are doing, for this page and Home. */
export function downloadsStatus(o: DownloadsOverview, percent: number | null): { text: string; warn: boolean } {
  const toGo = o.waitingCount - o.failed;
  if (toGo > 0 && o.waiting === "wifi")
    return { text: `${toGo} waiting for Wi-Fi. Allow mobile data in Settings to download now`, warn: true };
  if (toGo > 0 && o.waiting === "offline") return { text: `${toGo} waiting for a connection`, warn: true };
  if (toGo > 0) return { text: `Downloading, ${toGo} to go${percent != null ? ` (${percent}% of this one)` : ""}`, warn: false };
  if (o.failed > 0) return { text: `${o.failed} couldn't download`, warn: true };
  if (o.downloaded === 0) return { text: "Nothing downloaded yet", warn: false };
  return { text: `${o.downloaded} ${o.downloaded === 1 ? "song" : "songs"} · ${formatBytes(o.totalBytes)}`, warn: false };
}

/** Downloads: what is on the phone, what waits, what failed. */
export function DownloadsPage() {
  const nav = useNav();
  const playback = usePlayback();
  const { data, error } = useDownloadsOverview();
  const progress = useDownloadProgress();
  const percent = progressPercent(progress);
  const [busy, setBusy] = useState(false);

  const fail = (what: string, e: unknown) => {
    console.error(`${what} failed`, e);
    playback.showNotice({ kind: "error", text: `${what} failed: ${e instanceof Error ? e.message : String(e)}` });
  };

  const playable = (data?.items ?? []).filter((i) => i.state === "done" && i.trackId != null);
  const playableIds = playable.map((i) => i.trackId!);

  async function playFrom(item: DownloadItem) {
    const i = playable.indexOf(item);
    if (i < 0) return;
    try {
      await playback.play(playableIds, i);
    } catch (e) {
      fail("Playing the downloads", e);
    }
  }

  async function retry() {
    setBusy(true);
    try {
      await retryDownloads();
    } catch (e) {
      fail("Retrying the downloads", e);
    } finally {
      setBusy(false);
    }
  }

  async function removeAll() {
    let choice: string | null;
    try {
      choice = await showMenu("Remove all downloads?", data ? `${formatBytes(data.totalBytes)} on this phone` : null, [
        { id: "remove", label: "Remove all downloads" },
        { id: "cancel", label: "Keep them" },
      ]);
    } catch (e) {
      return fail("Opening the menu", e);
    }
    if (choice !== "remove") return;
    setBusy(true);
    try {
      await clearDownloads();
      playback.showNotice({ kind: "info", text: "Removed all downloads" });
    } catch (e) {
      fail("Removing the downloads", e);
    } finally {
      setBusy(false);
    }
  }

  async function itemMenu(item: DownloadItem) {
    const inLibrary = item.trackId != null;
    const items =
      item.state === "done"
        ? [
            { id: "next", label: "Play next", disabled: !inLibrary },
            { id: "queue", label: "Add to queue", disabled: !inLibrary },
            { id: "remove", label: "Remove download" },
          ]
        : item.state === "failed"
          ? [
              { id: "retry", label: "Try again", disabled: !inLibrary },
              { id: "remove", label: "Cancel download" },
            ]
          : [{ id: "remove", label: "Cancel download" }];
    let choice: string | null;
    try {
      choice = await showMenu(item.title, [item.artist, item.album].filter(Boolean).join(" · ") || null, items);
    } catch (e) {
      return fail("Opening the menu", e);
    }
    try {
      if (choice === "next") await playback.playNext([item.trackId!]);
      else if (choice === "queue") await playback.addToQueue([item.trackId!]);
      else if (choice === "retry") await addDownloads([item.trackId!]);
      else if (choice === "remove") {
        await removeDownloadPaths([item.path]);
        playback.showNotice({ kind: "info", text: item.state === "done" ? "Download removed" : "Download cancelled" });
      }
    } catch (e) {
      fail(`"${choice}" on "${item.title}"`, e);
    }
  }

  const status = data ? downloadsStatus(data, percent) : null;

  return (
    <section>
      <div className="page-head">
        <h1>Downloads</h1>
        {/* Held in place (disabled) until the list is in, so the heading doesn't grow. */}
        {(!data || playableIds.length > 0) && (
          <button className="play-round" aria-label="Play downloads" disabled={!data} onClick={() => void playback.play(playableIds, 0).catch((e) => fail("Playing the downloads", e))}>
            <PlayIcon size={22} />
          </button>
        )}
      </div>
      {error && <p className="error pad">{error}</p>}
      {!data && !error && (
        <>
          <p className="hint pad">{"\u00a0"}</p>
          <SkeletonRows />
        </>
      )}
      {data && status && (
        <>
          <p className={status.warn ? "hint warn pad" : "hint pad"}>{status.text}</p>
          <div className="hero-actions pad-x">
            {data.failed > 0 && (
              <button className="secondary small-btn" disabled={busy} onClick={() => void retry()}>
                Try failed again
              </button>
            )}
            {data.waiting === "wifi" && (
              <button className="secondary small-btn" onClick={() => nav.push({ kind: "settings", section: "downloads" })}>
                Settings
              </button>
            )}
            {data.items.length > 0 && (
              <button className="secondary small-btn" disabled={busy} onClick={() => void removeAll()}>
                Remove all
              </button>
            )}
          </div>
          {data.items.length === 0 && (
            <p className="hint pad">Download a song or an album from its menu to listen without a connection.</p>
          )}
          <ul className="list">
            {data.items.map((item) => (
              <li key={item.path} className="item-with-action">
                <button
                  className="item"
                  disabled={item.state === "done" && item.trackId == null}
                  onClick={() => (item.state === "done" ? void playFrom(item) : void itemMenu(item))}
                  {...longPress(() => void itemMenu(item))}
                >
                  {item.trackId != null ? <Art trackId={item.trackId} px={128} className="item-art" /> : <span className="item-art" />}
                  <span className="item-text">
                    <span className="item-title">{item.title}</span>
                    <ItemLine item={item} percent={progress?.path === item.path ? percent : null} />
                  </span>
                </button>
                <button className="icon ghost" aria-label={`More for ${item.title}`} onClick={() => void itemMenu(item)}>
                  <MoreIcon size={20} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ItemLine({ item, percent }: { item: DownloadItem; percent: number | null }) {
  const who = [item.artist, item.album].filter(Boolean).join(" · ");
  if (item.trackId == null && item.state === "done") return <span className="hint warn">No longer on the server · {who}</span>;
  switch (item.state) {
    case "downloading":
      return <span className="hint">Downloading{percent != null ? ` ${percent}%` : "…"}</span>;
    case "queued":
      return <span className="hint">Waiting · {who}</span>;
    case "failed":
      return <span className="hint warn">{item.error}</span>;
    case "done":
      return <span className="hint">{[who, item.bytes != null ? formatBytes(item.bytes) : null].filter(Boolean).join(" · ")}</span>;
  }
}
