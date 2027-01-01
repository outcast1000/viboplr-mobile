// Live radio on Home and in Search. It needs no server, so it is what a new
// user can play at once. The stations come from the core (live_radio/), which
// keeps the shelf's last answer, so Home draws it on its first frame (#9).

import { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useNav, type Page } from "../nav";
import { StationArt } from "../player/StationArt";
import { announceCoreSavedChanges } from "../plugins/api";
import type { RawSyncedSavedItem } from "../utils/savedItems";
import { RadioIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import { usePageReturns } from "../ui/PageFrame";
import { ShelfHead } from "../ui/ShelfHead";
import { SkeletonShelf } from "../ui/Skeleton";
import { radio, subtitle, type Shelf, type Station } from "./api";
import { onRadioChanges, useMine, useOnAir, usePlayStation, useStationMenu } from "./hooks";
import { StationRows } from "./StationRows";

const PAGE: Page = { kind: "radio" };
const SHELF_SIZE = 12;
const SEARCH_RESULTS = 5;
/** Longer than the library's: each query goes to the station directory. */
const SEARCH_DEBOUNCE_MS = 500;

/** The shelf as kept by the core, read once at app start: Home waits for
 *  this local read and draws it on its first frame. */
let kept: Shelf | null = null;
let keptRead: Promise<void> | null = null;
export function preloadLiveRadioShelf(): Promise<void> {
  keptRead ??= radio
    .shelfKept()
    .then((s) => {
      kept = s;
    })
    .catch((e) => console.error("reading the kept live radio shelf failed", e));
  return keptRead;
}

type Load = { shelf: Shelf; error: string | null } | null;

/** The user's favorite stations; with none, stations suggested for them
 *  (their library's genres, then the most played today). */
export function LiveRadioShelf() {
  const nav = useNav();
  const play = usePlayStation();
  const menu = useStationMenu();
  const [load, setLoad] = useState<Load>(() => (kept ? { shelf: kept, error: null } : null));
  const [attempt, setAttempt] = useState(0);
  const [changes, setChanges] = useState(0);
  // Back from the radio's pages the favorites may have changed.
  const returns = usePageReturns();
  useEffect(() => onRadioChanges(() => setChanges((n) => n + 1)), []);

  useEffect(() => {
    let live = true;
    // A retry takes the error away; stations already on screen stay.
    setLoad((l) => (l?.error ? (l.shelf.stations.length > 0 ? { ...l, error: null } : null) : l));
    // What is kept first (a star changed it), then fresh from the directory.
    radio
      .shelfKept()
      .then((s) => live && (s.stations.length > 0 || s.favorites) && setLoad((l) => (l?.error ? l : { shelf: s, error: null })))
      .catch((e) => console.error("reading the kept live radio shelf failed", e))
      .then(() => radio.shelf())
      .then((s) => {
        kept = s;
        if (live) setLoad({ shelf: s, error: null });
      })
      .catch((e) => {
        console.error("loading the live radio shelf failed", e);
        // A failure keeps the stations on screen and says so under the
        // heading, with Try again: they may not play now.
        if (live) setLoad((l) => ({ shelf: l?.shelf ?? { stations: [], favorites: false }, error: e instanceof Error ? e.message : String(e) }));
      });
    return () => {
      live = false;
    };
  }, [attempt, returns, changes]);

  const stations = useMemo(() => (load?.shelf.stations ?? []).slice(0, SHELF_SIZE), [load]);
  const onAir = useOnAir(stations);

  if (load && !load.error && stations.length === 0) {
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
  const now = Date.now();
  return (
    <>
      <ShelfHead
        title="Live radio"
        subtitle={load?.shelf.favorites ? "Your favorite internet stations" : "Internet stations picked for you. No account or server needed"}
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
        {stations.map((s) => (
          <button key={s.id} className="tile" onClick={() => void play(s)} {...longPress((el) => void menu(s, {}, el))}>
            <StationArt src={s.image} className="tile-art" />
            <span className="tile-title">{s.name}</span>
            <span className="hint tile-sub">{subtitle(s, onAir(s), now, load?.shelf.favorites ? s.note : null)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** Wait, then ask; the rows on screen stay until the new answer replaces
 *  them, so the block doesn't blink out and back on each keystroke (#9). */
function useDebounced<T>(query: string, ask: (q: string) => Promise<T[]>, minLength: number): { rows: T[]; error: string | null } {
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (query.trim().length < minLength) {
      setRows([]);
      setError(null);
      return;
    }
    const t = setTimeout(() => {
      ask(query)
        .then((r) => {
          if (!live) return;
          setRows(r);
          setError(null);
        })
        .catch((e) => {
          console.error(`searching live radio for "${query}" failed`, e);
          if (!live) return;
          setRows([]);
          setError(e instanceof Error ? e.message : String(e));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // `ask` is a module function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, minLength]);
  return { rows, error };
}

const findStations = (q: string) => radio.find(q, SEARCH_RESULTS);
const findAirplay = (q: string) => radio.searchSongs("both", q, SEARCH_RESULTS);

/** Search: stations by name (the user's own first), under what the library
 *  has; then stations playing the song or artist typed, now or this week. */
export function StationResults({ query }: { query: string }) {
  const nav = useNav();
  const { mine } = useMine();
  const stations = useDebounced(query, findStations, 2);
  const airplay = useDebounced(query, findAirplay, 2);
  const onAir = useOnAir(stations.rows);
  const allStations = (
    <button className="link" onClick={() => nav.push(PAGE)}>
      All stations
    </button>
  );
  return (
    <>
      {(stations.error || stations.rows.length > 0) && (
        <>
          <div className="section-head">
            <h2 className="section-title">Live radio</h2>
            {allStations}
          </div>
          {stations.error && <p className="hint pad">{stations.error}</p>}
          <StationRows stations={stations.rows} favorites={mine?.favorites ?? null} onAir={onAir} />
        </>
      )}
      {(airplay.error || airplay.rows.length > 0) && (
        <>
          <div className="section-head">
            <h2 className="section-title">Radio airplay</h2>
          </div>
          {airplay.error && <p className="hint pad">{airplay.error}</p>}
          <StationRows stations={airplay.rows} favorites={mine?.favorites ?? null} onAir={(s: Station) => (s.match ? null : onAir(s))} />
        </>
      )}
    </>
  );
}

/** At app start, once the plugins run: say if moving the stations over from
 *  the Live Radio plugin failed, and hand the sync providers the favorites
 *  the core writes (moved over, starred, refreshed), as the plugin's own
 *  `saved.put` did. */
export function startLiveRadio(notify: (n: { kind: "error" | "info"; text: string }) => void): () => void {
  radio
    .status()
    .then((s) => {
      if (s.error) notify({ kind: "error", text: s.error });
      if (s.changes.length > 0) announceCoreSavedChanges(s.changes);
    })
    .catch((e) => console.error("reading live radio's move from the plugin failed", e));
  const off = listen<RawSyncedSavedItem[]>("saved-local-change", (e) => announceCoreSavedChanges(e.payload));
  return () => {
    off.then((f) => f()).catch((e) => console.error("unlisten saved-local-change failed", e));
  };
}
