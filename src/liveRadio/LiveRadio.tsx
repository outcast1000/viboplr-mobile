// Live radio on Home and in Search: the app's side of the bundled Live Radio
// plugin, which has the stations (its Home shelf and its search) and its own
// screen. It needs no server, so it is what a new user can play at once.

import { useEffect, useState } from "react";
import { getAnswers, putAnswer } from "../plugins/answers";
import { useNav, type Page } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { StationArt } from "../player/StationArt";
import { events } from "../plugins/events";
import { pluginsStarted } from "../plugins/host";
import { toStation } from "../plugins/livePlay";
import type { Station } from "../queue/api";
import { RadioIcon } from "../ui/icons";
import { ShelfHead } from "../ui/ShelfHead";
import { SkeletonShelf } from "../ui/Skeleton";
import { usePageReturns } from "../ui/PageFrame";

const PLUGIN = "live-radio";
const PAGE: Page = { kind: "pluginView", pluginId: PLUGIN, viewId: "radio", title: "Live radio" };
const SHELF_SIZE = 12;
const SEARCH_RESULTS = 5;
/** Longer than the library's: each query goes to the station directory. */
const SEARCH_DEBOUNCE_MS = 500;

interface StationRow extends Station {
  detail: string;
}

/** A plugin's answer (`HomeShelfResult`, `PluginSearchResult`) as stations. Pure — tested. */
export function stationRows(answer: unknown): StationRow[] {
  const a = (answer ?? {}) as { status?: string; message?: string; items?: unknown[]; tracks?: unknown[] };
  if (a.status === "error") throw new Error(a.message || "the station list failed");
  if (a.status !== "ok") return [];
  const rows = a.items
    ? (a.items as { subtitle?: string; tracks?: unknown[] }[]).map((i) => ({ track: i.tracks?.[0], detail: i.subtitle }))
    : (a.tracks ?? []).map((t) => ({ track: t, detail: (t as { snippet?: string }).snippet }));
  return rows.flatMap(({ track, detail }) => {
    const s = toStation(track);
    return s ? [{ ...s, detail: detail ?? "" }] : [];
  });
}

/** Plays a station through the plugin, which keeps it in "Recently played" and
 *  reports the play to the station directory. */
function usePlayStation() {
  const { showNotice } = usePlayback();
  return (s: StationRow) => {
    events.runAction(PLUGIN, "play-station", { url: s.url, name: s.title, image: s.imageUrl }).catch((e) => {
      console.error(`playing the station "${s.title}" failed`, e);
      showNotice({ kind: "error", text: `Couldn't play ${s.title}: ${e instanceof Error ? e.message : String(e)}` });
    });
  };
}

type Load = { rows: StationRow[]; favorites: boolean; error: string | null } | null;

/** Where the shelf's last answer is kept (`home_shelf` answers). */
const keptKey = (popular: boolean) => (popular ? `${PLUGIN}:popular` : PLUGIN);

/** The shelf as last drawn, per `popular`, read back from the core at app
 *  start: Home draws it on its first frame, before the plugin has started,
 *  and the plugin's answer replaces it in place (#9). */
const keptShelves = new Map<string, Load>();
let keptRead: Promise<void> | null = null;

/** Read the kept shelves; Home waits for this before drawing (a local read). */
export function preloadLiveRadioShelf(): Promise<void> {
  keptRead ??= getAnswers<{ rows: StationRow[]; favorites: boolean }>("home_shelf", [keptKey(false), keptKey(true)])
    .then((answers) => {
      for (const a of answers) {
        if (a.value && Array.isArray(a.value.rows)) keptShelves.set(a.key, { rows: a.value.rows, favorites: a.value.favorites === true, error: null });
      }
    })
    .catch((e) => console.error("reading the kept live radio shelf failed", e));
  return keptRead;
}

/** The user's stations; with `popular` (no server yet) and none of their own,
 *  the directory's most played, so there is something to play right away. */
export function LiveRadioShelf({ popular = false }: { popular?: boolean }) {
  const nav = useNav();
  const play = usePlayStation();
  const [load, setLoad] = useState<Load>(() => keptShelves.get(keptKey(popular)) ?? null);
  const [attempt, setAttempt] = useState(0);
  // Back from the plugin's screen the favorites may have changed.
  const returns = usePageReturns();

  useEffect(() => {
    let live = true;
    // Stations already on screen stay until the new answer.
    // A retry takes the error away; stations already on screen stay.
    setLoad((l) => (l?.error ? (l.rows.length > 0 ? { ...l, error: null } : null) : l));
    (async () => {
      await pluginsStarted();
      const mine = stationRows(await events.fetchShelf(PLUGIN, "favorites", SHELF_SIZE));
      if (mine.length > 0 || !popular) return { rows: mine, favorites: true, error: null };
      return { rows: stationRows(await events.search(PLUGIN, "stations", "", SHELF_SIZE)), favorites: false, error: null };
    })()
      .catch((e) => {
        console.error("loading the live radio shelf failed", e);
        return { rows: [], favorites: false, error: e instanceof Error ? e.message : String(e) };
      })
      .then((r) => {
        if (!r.error) {
          keptShelves.set(keptKey(popular), r);
          putAnswer("home_shelf", keptKey(popular), { rows: r.rows, favorites: r.favorites });
        }
        // A failure keeps the stations on screen (kept or fresh) and says so
        // under the heading, with Try again: they may not play now.
        if (live) setLoad((l) => (r.error && l && l.rows.length > 0 ? { ...l, error: r.error } : r));
      });
    return () => {
      live = false;
    };
  }, [popular, attempt, returns]);

  if (load && !load.error && load.rows.length === 0) {
    return (
      <ul className="list">
        <li>
          <button className="item" onClick={() => nav.push(PAGE)}>
            <span className="item-art icon-art">
              <RadioIcon />
            </span>
            <span className="item-text">
              <span className="item-title">Live radio</span>
              <span className="hint">Find internet radio stations</span>
            </span>
          </button>
        </li>
      </ul>
    );
  }
  return (
    <>
      <ShelfHead
        title="Live radio"
        subtitle={load?.favorites ? "Your favorite internet stations" : "Popular internet stations from around the world. No account or server needed"}
        action={
          <button className="link" onClick={() => nav.push(PAGE)}>
            All stations
          </button>
        }
      />
      {!load && <SkeletonShelf />}
      {load?.error && (
        <p className="error pad">
          {load.error}.{" "}
          <button className="link" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      <div className="shelf">
        {load?.rows.map((s) => (
          <button key={s.url} className="tile" onClick={() => play(s)}>
            <StationArt src={s.imageUrl} className="tile-art" />
            <span className="tile-title">{s.title}</span>
            <span className="hint tile-sub">{s.detail}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** Search: stations by name, under what the library has. */
export function StationResults({ query }: { query: string }) {
  const nav = useNav();
  const play = usePlayStation();
  const [rows, setRows] = useState<StationRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // The stations shown stay until the new answer replaces them, so the
    // block doesn't blink out and back on each keystroke (#9).
    if (query.length < 2) {
      setRows([]);
      setError(null);
      return;
    }
    const t = setTimeout(() => {
      pluginsStarted()
        .then(() => events.search(PLUGIN, "stations", query, SEARCH_RESULTS))
        .then((a) => {
          if (!live) return;
          setRows(stationRows(a).slice(0, SEARCH_RESULTS));
          setError(null);
        })
        .catch((e) => {
          console.error(`searching stations for "${query}" failed`, e);
          if (!live) return;
          setRows([]);
          setError(e instanceof Error ? e.message : String(e));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  if (!error && rows.length === 0) return null;
  return (
    <>
      <div className="section-head">
        <h2 className="section-title">Live radio</h2>
        <button className="link" onClick={() => nav.push(PAGE)}>
          All stations
        </button>
      </div>
      {error && <p className="hint pad">{error}</p>}
      <ul className="list">
        {rows.map((s) => (
          <li key={s.url}>
            <button className="item" onClick={() => play(s)}>
              <StationArt src={s.imageUrl} className="item-art" />
              <span className="item-text">
                <span className="item-title">{s.title}</span>
                <span className="hint">{s.detail}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
