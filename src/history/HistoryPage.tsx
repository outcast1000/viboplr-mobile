import { useEffect, useRef, useState } from "react";
import { formatDuration } from "../library/api";
import { useNav } from "../nav";
import { Art } from "../player/Art";
import { usePlayback } from "../player/PlayerContext";
import { useMenus } from "../library/menus";
import { longPress } from "../ui/menu";
import { SkeletonRows } from "../ui/Skeleton";
import {
  historyArtistsPage,
  historyRecentPage,
  historyTracksPage,
  type HistoryArtistStats,
  type HistoryEntry,
  type HistoryMostPlayed,
  type HistoryPage as Page,
  type PageQuery,
} from "./api";
import { DEFAULT_HISTORY_RANGE, HISTORY_PAGE_SIZE, HISTORY_RANGES, HISTORY_TABS, playedAgo, playsLabel, rangeSinceTs, type HistoryRange, type HistoryTab } from "./historyView";

const TAB_LABEL: Record<HistoryTab, string> = { recent: "Plays", tracks: "Tracks", artists: "Artists" };
const LOADERS: Record<HistoryTab, (q: PageQuery) => Promise<Page<unknown>>> = {
  recent: historyRecentPage,
  tracks: historyTracksPage,
  artists: historyArtistsPage,
};

type Row = HistoryEntry | HistoryMostPlayed | HistoryArtistStats;

/** What was played on this phone: the play log, then the most played tracks
 *  and artists, over one time range for all three (as on the desktop). */
export function HistoryPage() {
  const [tab, setTab] = useState<HistoryTab>("recent");
  const [range, setRange] = useState<HistoryRange>(DEFAULT_HISTORY_RANGE);
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [totals, setTotals] = useState<Partial<Record<HistoryTab, number>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const span = useRef<{ sinceTs: number | null; asOf: number }>({ sinceTs: null, asOf: 0 });
  const gen = useRef(0);

  // The first page of the tab on screen, and every tab's total for its label.
  useEffect(() => {
    const mine = ++gen.current;
    const sinceTs = rangeSinceTs(range);
    const asOf = Math.floor(Date.now() / 1000);
    span.current = { sinceTs, asOf };
    setRows([]);
    setTotal(null);
    setError(null);
    setBusy(true);
    LOADERS[tab]({ sinceTs, asOf, offset: 0, limit: HISTORY_PAGE_SIZE })
      .then((p) => {
        if (mine !== gen.current) return;
        setRows(p.rows as Row[]);
        setTotal(p.total);
      })
      .catch((e) => {
        console.error(`loading history (${tab}, ${range}) failed`, e);
        if (mine === gen.current) setError(String(e));
      })
      .finally(() => mine === gen.current && setBusy(false));
    for (const t of HISTORY_TABS) {
      LOADERS[t]({ sinceTs, asOf, offset: 0, limit: 0 })
        .then((p) => mine === gen.current && setTotals((s) => ({ ...s, [t]: p.total })))
        .catch((e) => console.error(`counting history (${t}) failed`, e));
    }
  }, [tab, range]);

  async function more() {
    const mine = gen.current;
    setBusy(true);
    try {
      const p = await LOADERS[tab]({ ...span.current, offset: rows.length, limit: HISTORY_PAGE_SIZE });
      if (mine === gen.current) setRows((r) => [...r, ...(p.rows as Row[])]);
    } catch (e) {
      console.error(`loading more history (${tab}) failed`, e);
      if (mine === gen.current) setError(String(e));
    } finally {
      if (mine === gen.current) setBusy(false);
    }
  }

  const rangeLabel = HISTORY_RANGES.find((r) => r.key === range)?.label.toLowerCase() ?? "";

  return (
    <section>
      <div className="page-head">
        <h1>History</h1>
      </div>
      <div className="segmented" role="tablist" aria-label="History">
        {HISTORY_TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "seg on" : "seg"} onClick={() => setTab(t)}>
            {TAB_LABEL[t]}
            {totals[t] != null && <span className="chip-count">{totals[t]}</span>}
          </button>
        ))}
      </div>
      <div className="chips" role="group" aria-label="Time range">
        {HISTORY_RANGES.map((r) => (
          <button key={r.key} className={range === r.key ? "chip on" : "chip"} onClick={() => setRange(r.key)}>
            {r.label}
          </button>
        ))}
      </div>

      {error && <p className="error pad">{error}</p>}
      {busy && rows.length === 0 && !error && <SkeletonRows art={tab === "artists" ? "round" : "square"} />}
      {!busy && !error && total === 0 && (
        <p className="hint pad">
          {range === "all-time"
            ? "Nothing played yet. A track counts once played for half its length or 4 minutes."
            : `Nothing played in the last ${rangeLabel}.`}
        </p>
      )}

      {tab === "recent" && <TrackHistory rows={rows as HistoryEntry[]} detail={(r) => playedAgo((r as HistoryEntry).played_at)} />}
      {tab === "tracks" && (
        <TrackHistory rows={rows as HistoryMostPlayed[]} ranked detail={(r) => playsLabel((r as HistoryMostPlayed).play_count)} />
      )}
      {tab === "artists" && <ArtistHistory rows={rows as HistoryArtistStats[]} />}

      {total != null && rows.length > 0 && rows.length < total && (
        <div className="more">
          <button className="secondary" disabled={busy} onClick={() => void more()}>
            {busy ? "Loading…" : `Show more (${total - rows.length} left)`}
          </button>
        </div>
      )}
    </section>
  );
}

/** Plays or ranked tracks. A tap plays the playable rows from there; a play
 *  whose song is no longer on a server shows, but can't be played. */
function TrackHistory({
  rows,
  ranked = false,
  detail,
}: {
  rows: (HistoryEntry | HistoryMostPlayed)[];
  ranked?: boolean;
  detail: (r: HistoryEntry | HistoryMostPlayed) => string;
}) {
  const playback = usePlayback();
  const menus = useMenus();
  const [starting, setStarting] = useState<number | null>(null);
  const current = playback.current?.trackId;

  async function play(index: number) {
    const ids: number[] = [];
    let start = 0;
    rows.forEach((r, i) => {
      if (r.display_track_id == null) return;
      if (i === index) start = ids.length;
      ids.push(r.display_track_id);
    });
    setStarting(index);
    try {
      await playback.play(ids, start);
    } finally {
      setStarting(null);
    }
  }

  return (
    <ul className="list">
      {rows.map((r, i) => {
        const playable = r.display_track_id != null;
        const key = "id" in r ? `p${r.id}` : `t${r.history_track_id}`;
        return (
          <li key={key}>
            <button
              className={playable && r.display_track_id === current ? "item current" : "item"}
              disabled={!playable}
              onClick={() => void play(i)}
              {...longPress((el) =>
                void menus.track(
                  {
                    trackId: r.display_track_id,
                    title: r.display_title,
                    artist: r.display_artist,
                    album: r.display_album,
                    durationSecs: r.display_duration_secs,
                  },
                  el,
                ),
              )}
            >
              {ranked && <span className="num">{(r as HistoryMostPlayed).rank}</span>}
              <Art trackId={r.display_track_id} px={128} className="item-art" />
              <span className="item-text">
                <span className="item-title">{r.display_title}</span>
                <span className="hint">
                  {starting === i
                    ? "Starting…"
                    : [r.display_artist, playable ? null : "not on your servers", detail(r), formatDuration(r.display_duration_secs)]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** History counts artists by name, not by library id: a tap searches the
 *  library for the name. */
function ArtistHistory({ rows }: { rows: HistoryArtistStats[] }) {
  const nav = useNav();
  return (
    <ul className="list">
      {rows.map((a) => (
        <li key={a.history_artist_id}>
          <button className="item" onClick={() => nav.push({ kind: "search", query: a.display_name })}>
            <span className="num">{a.rank}</span>
            <span className="item-text">
              <span className="item-title">{a.display_name || "Unknown artist"}</span>
              <span className="hint">
                {playsLabel(a.play_count)} · {a.track_count} {a.track_count === 1 ? "track" : "tracks"}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
