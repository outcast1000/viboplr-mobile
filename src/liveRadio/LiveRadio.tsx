// Live radio on Home and in Search. It needs no server, so it is what a new
// user can play at once. The stations come from the core (live_radio/), which
// keeps the shelves' last answer, so Home draws them on its first frame (#9).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { useNav, type Page } from "../nav";
import { StationArt } from "../player/StationArt";
import { announceCoreSavedChanges } from "../plugins/api";
import type { RawSyncedSavedItem } from "../utils/savedItems";
import { stationUrl } from "../utils/stationOpen";
import { RadioIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import { EmptyShelf } from "../ui/EmptyShelf";
import { usePageActive } from "../ui/PageFrame";
import { ShelfHead } from "../ui/ShelfHead";
import { SkeletonShelf } from "../ui/Skeleton";
import { radio, stationAtAddress, stationUrls, subtitle, type OnAirSong, type Shelves, type Station } from "./api";
import { onRadioChanges, useMine, useOnAir, usePlayStation, useStationMenu } from "./hooks";
import { asking, changed, edited, failed, favoritesCame, opened, suggestedCame, UNREAD, type Ask, type ShelvesView } from "./shelves";
import { StationRows } from "./StationRows";

const PAGE: Page = { kind: "radio" };
const SHELF_SIZE = 12;
const SEARCH_RESULTS = 5;
/** Longer than the library's: each query goes to the station directory. */
const SEARCH_DEBOUNCE_MS = 500;

/** The shelves as kept by the core, read once at app start: Home waits for
 *  this local read and draws them on its first frame. */
let kept: Shelves | null = null;
let keptRead: Promise<void> | null = null;
export function preloadLiveRadioShelves(): Promise<void> {
  keptRead ??= radio
    .shelvesKept()
    .then((s) => {
      kept = s;
    })
    .catch((e) => console.error("reading the kept live radio shelves failed", e));
  return keptRead;
}

/** Home's live radio shelves (`shelves.ts` has the rules): settled each time
 *  Home opens, is returned to or comes back from the background, then asked
 *  for afresh (the core asks the directory at most every 10 minutes). Each
 *  shelf is asked for, and fails, on its own. */
function useShelves() {
  const active = usePageActive();
  const [view, setView] = useState<ShelvesView>(() => (kept ? opened(UNREAD, kept) : UNREAD));
  // Only the newest read and the newest answer of each kind count.
  const reads = useRef(0);
  const asks = useRef({ favorites: 0, suggested: 0 });

  const read = useCallback(async (then: (v: ShelvesView, k: Shelves) => ShelvesView): Promise<Shelves | null> => {
    const n = ++reads.current;
    try {
      const s = await radio.shelvesKept();
      if (n === reads.current) {
        kept = s;
        setView((v) => then(v, s));
      }
      return s;
    } catch (e) {
      console.error("reading the kept live radio shelves failed", e);
      return null;
    }
  }, []);

  const ask = useCallback(<T,>(shelf: "favorites" | "suggested", what: () => Promise<T>, then: (v: ShelvesView, answer: T) => ShelvesView) => {
    const n = ++asks.current[shelf];
    const latest = () => n === asks.current[shelf];
    setView((v) => asking(v, shelf));
    what()
      .then((answer) => latest() && setView((v) => then(v, answer)))
      .catch((e) => {
        console.error(`loading the ${shelf} radios for Home failed`, e);
        if (latest()) setView((v) => failed(v, shelf, e instanceof Error ? e.message : String(e)));
      });
  }, []);
  const askFavorites = useCallback(() => ask("favorites", () => radio.refresh(false), (v, mine) => favoritesCame(v, mine.favorites)), [ask]);
  const askSuggested = useCallback(
    () =>
      ask("suggested", radio.shelves, (v, fresh) => {
        kept = fresh;
        return suggestedCame(v, fresh);
      }),
    [ask],
  );

  // Covered, Home settles too, unseen, so it is ready when it is back.
  useEffect(() => {
    const settled = read(opened);
    if (!active) return;
    void settled.then((s) => {
      if ((s ?? kept)?.favorites.length) askFavorites();
      askSuggested();
    });
  }, [active, read, askFavorites, askSuggested]);

  useEffect(() => {
    const onScreen = () => active && document.visibilityState === "visible";
    const offChanges = onRadioChanges(() => {
      if (onScreen()) setView(changed);
      void read(onScreen() ? edited : opened);
    });
    const onVisibility = () => {
      if (!active) return;
      const settled = read(opened);
      if (document.visibilityState !== "visible") return;
      // The one shelf without favorites isn't asked for here: a failure adds
      // a line to it, which would push down what the user came back to.
      void settled.then((s) => {
        if (!(s ?? kept)?.favorites.length) return;
        askFavorites();
        askSuggested();
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      offChanges();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, read, askFavorites, askSuggested]);

  return { view, askFavorites, askSuggested };
}

/** Live radio on Home. With favorites: "Favorite radios", then the shelf
 *  Home puts between (`children`), then "Suggested radios". With none: one
 *  shelf of suggestions, "Live radio", then `children`. */
export function LiveRadioShelves({ children }: { children?: ReactNode }) {
  const nav = useNav();
  const { view, askFavorites, askSuggested } = useShelves();
  const favorites = useMemo(() => view.favorites.slice(0, SHELF_SIZE), [view.favorites]);
  const suggested = useMemo(() => view.suggested.slice(0, SHELF_SIZE), [view.suggested]);
  const all = useMemo(() => [...favorites, ...suggested], [favorites, suggested]);
  const onAir = useOnAir(all);
  const allStations = (
    <button className="link" onClick={() => nav.push(PAGE)}>
      All stations
    </button>
  );
  const { favoritesAsk, suggestedAsk } = view;
  const two = favorites.length > 0;
  return (
    <>
      {two ? (
        <>
          <ShelfHead
            title="Favorite radios"
            subtitle={favoritesAsk.error ? <FailedLine text="Couldn't refresh these stations." ask={favoritesAsk} retry={askFavorites} /> : "Your favorite internet stations"}
            action={allStations}
          />
          <StationTiles stations={favorites} onAir={onAir} notes />
        </>
      ) : (
        <OnlySuggested view={view} stations={suggested} onAir={onAir} action={allStations} retry={askSuggested} />
      )}
      {children}
      {two && (
        <>
          <ShelfHead
            title="Suggested radios"
            subtitle={
              suggestedAsk.error && suggested.length > 0 ? (
                <FailedLine text="Couldn't refresh these stations." ask={suggestedAsk} retry={askSuggested} />
              ) : (
                "Internet stations picked for you"
              )
            }
          />
          {suggested.length > 0 ? (
            <StationTiles stations={suggested} onAir={onAir} />
          ) : suggestedAsk.error && !suggestedAsk.asking ? (
            <EmptyShelf
              note={
                <>
                  <span className="error">Couldn't load suggested stations.</span>
                  <button className="link" onClick={askSuggested}>
                    Try again
                  </button>
                </>
              }
            />
          ) : view.answered && !suggestedAsk.error ? (
            <EmptyShelf note="No stations to suggest right now. All stations, above, has many more." />
          ) : (
            <SkeletonShelf />
          )}
        </>
      )}
    </>
  );
}

/** The one shelf there is without favorites, for a new user what Home leads with. */
function OnlySuggested({
  view,
  stations,
  onAir,
  action,
  retry,
}: {
  view: ShelvesView;
  stations: Station[];
  onAir: (s: Station) => OnAirSong | null;
  action: ReactNode;
  retry: () => void;
}) {
  const nav = useNav();
  const { asking: again, error } = view.suggestedAsk;
  if (stations.length === 0 && !error && (view.read || view.answered)) {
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
      <ShelfHead title="Live radio" subtitle="Internet stations picked for you. No account or server needed" action={action} />
      {/* A retry takes the error away; stations already on screen stay. */}
      {stations.length === 0 && (!error || again) && <SkeletonShelf />}
      {error && !again && (
        <p className="error pad">
          {error}.{" "}
          <button className="link" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      <StationTiles stations={stations} onAir={onAir} />
    </>
  );
}

/** A failed refresh, in the subtitle's line: the shelves below don't move (#9). */
function FailedLine({ text, ask, retry }: { text: string; ask: Ask; retry: () => void }) {
  return (
    <>
      <span className="error">{text}</span>{" "}
      <button className="link" disabled={ask.asking} onClick={retry}>
        {ask.asking ? "Trying…" : "Try again"}
      </button>
    </>
  );
}

/** Stations side by side. With `notes`, the user's note on each is in its line. */
function StationTiles({ stations, onAir, notes = false }: { stations: Station[]; onAir: (s: Station) => OnAirSong | null; notes?: boolean }) {
  const play = usePlayStation();
  const menu = useStationMenu();
  const now = Date.now();
  return (
    <div className="shelf">
      {stations.map((s) => (
        <button key={s.id} className="tile" onClick={() => void play(s)} {...longPress((el) => void menu(s, { sayStar: true }, el))}>
          <StationArt src={s.image} className="tile-art" />
          <span className="tile-title">{s.name}</span>
          <span className="hint tile-sub">{subtitle(s, onAir(s), now, notes ? s.note : null)}</span>
        </button>
      ))}
    </div>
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
const findAirplay = (q: string) => radio.searchSongs(q, SEARCH_RESULTS);

/** Search: a stream address typed or pasted is a station of its own; anything
 *  else searches the stations by name and by what they play. */
export function StationResults({ query }: { query: string }) {
  const url = stationUrl(query);
  return url ? <StationAtAddress url={url} /> : <FoundStations query={query} />;
}

/** The station at an address: there at once, under its host's name, and under
 *  its own once the directory names it. The address itself is contacted only
 *  when it is played or starred. */
function StationAtAddress({ url }: { url: string }) {
  const { mine } = useMine();
  const [known, setKnown] = useState<Station | null>(null);
  const station = known && stationUrls(known).includes(url) ? known : stationAtAddress({ url, name: null });
  const onAir = useOnAir([known]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      radio
        .identify(url)
        .then((s) => live && setKnown(s))
        // It still plays; only its name and logo are missing.
        .catch((e) => console.error("looking up a typed station address failed", e));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [url]);
  return (
    <>
      <div className="section-head">
        <h2 className="section-title">Live radio</h2>
      </div>
      <StationRows
        stations={[station]}
        favorites={mine?.favorites ?? null}
        onAir={onAir}
        says={station === known ? undefined : () => "Play the station at this address"}
      />
    </>
  );
}

/** Stations by name (the user's own first), under what the library
 *  has; then stations playing the song or artist typed, now or this week. */
function FoundStations({ query }: { query: string }) {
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
