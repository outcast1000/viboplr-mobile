// Live radio's own page: Home (the station playing, favorites, recently
// played, most listened, stations for you, popular ones), On air (what the stations the
// radio service watches play now; for a song, one list with the ones that
// played it this week),
// Discover (the directory by name, genre, language, country, region and
// quality) and the songs heard.
// Mobile's native take on the Live Radio plugin's screen (v0.7.0).

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { trackRadioTab } from "../telemetry";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { longPress, showMenu, waitOn } from "../ui/menu";
import { usePageActive } from "../ui/PageFrame";
import { movedRow, useRowDrag } from "../ui/rowDrag";
import { SkeletonRows, SkeletonText } from "../ui/Skeleton";
import {
  AIR_SORTS,
  airGenres,
  airMenuItems,
  airPage,
  airSearchList,
  airStation,
  capitalized,
  creditedArtist,
  describe,
  filterAir,
  filterWords,
  formatWhen,
  GENRES,
  isFiltered,
  nothingFound,
  ORDERS,
  QUALITIES,
  radio,
  sameStation,
  songQueryOk,
  stationUrls,
  type AirEntry,
  type AirShow,
  type AirSort,
  type Choice,
  type Filters,
  type HeardSong,
  type Listening,
  type OnAirSong,
  type RadioTab,
  type Station,
  type Suggestions,
} from "./api";
import { countryChanged, onCountryChange, onHeard, radioChanged, TabVisible, useFail, useMine, useOnAir, usePlayingStation } from "./hooks";
import { byListening, clearListening, listenedText, listenedTotal, mostListened, setFavoritesByListening, useSettledListening } from "./listening";
import { StationRows } from "./StationRows";

const TABS: { id: RadioTab; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "onair", label: "On air" },
  { id: "discover", label: "Discover" },
  { id: "heard", label: "Heard" },
];

export function RadioPage({
  tab: initialTab,
  query,
  genre,
  similarTo,
}: {
  tab?: RadioTab;
  query?: string;
  genre?: string;
  similarTo?: Station;
}) {
  const [tab, setTab] = useState<RadioTab>(initialTab ?? "home");
  // Discover opens on a genre or "More like this" from elsewhere, or from Home's "More".
  const [discoverFrom, setDiscoverFrom] = useState<{ genre?: string; similarTo?: Station; n: number }>({ genre, similarTo, n: 0 });
  // On air opens searching from a sheet's "Radios playing this artist", or
  // from Discover's "Find stations playing …".
  const [airFrom, setAirFrom] = useState<{ query?: string; n: number }>({ query, n: 0 });
  const [shown, setShown] = useState<Set<RadioTab>>(() => new Set([initialTab ?? "home"]));
  // Each tab is a screen of its own in the usage data.
  // The shell leaves the Radio page's screen to it: it reports its tab when
  // it switches, and again whenever it is uncovered.
  const pageKey = useId();
  const active = usePageActive();
  useEffect(() => {
    if (active) trackRadioTab(tab, pageKey);
  }, [tab, active, pageKey]);
  const open = (t: RadioTab) => {
    setTab(t);
    setShown((s) => (s.has(t) ? s : new Set([...s, t])));
  };
  return (
    <section>
      <div className="page-head">
        <h1>Live radio</h1>
      </div>
      <div className="segmented" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "seg on" : "seg"} onClick={() => open(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {/* Each tab keeps its place once opened. */}
      <div hidden={tab !== "home"}>
        <TabVisible.Provider value={tab === "home"}>
          {shown.has("home") && (
            <HomeTab
              onGenre={(g) => {
                setDiscoverFrom((d) => ({ genre: g, n: d.n + 1 }));
                open("discover");
              }}
              onDiscover={() => open("discover")}
            />
          )}
        </TabVisible.Provider>
      </div>
      <div hidden={tab !== "onair"}>
        <TabVisible.Provider value={tab === "onair"}>
          {shown.has("onair") && <OnAirTab key={airFrom.n} query={airFrom.query} visible={tab === "onair"} />}
        </TabVisible.Provider>
      </div>
      <div hidden={tab !== "discover"}>
        <TabVisible.Provider value={tab === "discover"}>
          {shown.has("discover") && (
            <DiscoverTab
              key={discoverFrom.n}
              genre={discoverFrom.genre}
              similarTo={discoverFrom.similarTo}
              onSongs={(q) => {
                setAirFrom((a) => ({ query: q, n: a.n + 1 }));
                open("onair");
              }}
            />
          )}
        </TabVisible.Provider>
      </div>
      <div hidden={tab !== "heard"}>
        <TabVisible.Provider value={tab === "heard"}>{shown.has("heard") && <HeardTab />}</TabVisible.Provider>
      </div>
    </section>
  );
}

// ---- Home -------------------------------------------------------------------

const FAVORITES_ORDERS: Choice[] = [
  { value: "yours", label: "Your order" },
  { value: "listened", label: "Most listened" },
];

function HomeTab({ onGenre, onDiscover }: { onGenre: (tag: string) => void; onDiscover: () => void }) {
  const fail = useFail();
  const { mine: stations, error } = useMine();
  const { latest, settled, settle, error: listeningError } = useSettledListening();
  // Drawn together: the favorites come in their order, and Most listened
  // doesn't land above what is already shown.
  const mine = latest || listeningError ? stations : null;
  const queued = usePlayingStation();
  // The queue knows only its name, address and logo: the user's copy has
  // its directory id and tags, which starring and playing it keep.
  const playing = useMemo(
    () => (queued && [...(mine?.favorites ?? []), ...(mine?.recents ?? [])].find((s) => sameStation(s, queued))) || queued,
    [queued, mine],
  );
  const [adding, setAdding] = useState(false);
  const [arranging, setArranging] = useState(false);
  const many = (mine?.favorites.length ?? 0) > 1;
  const mostFirst = many && !!latest?.favoritesByListening;
  const canArrange = many && !mostFirst;
  useEffect(() => {
    if (mine && !canArrange) setArranging(false);
  }, [mine, canArrange]);
  const [suggest, setSuggest] = useState<{ s: Suggestions | null; error: string | null; loading: boolean }>({ s: null, error: null, loading: true });

  const loadSuggestions = useCallback((force: boolean) => {
    setSuggest((x) => ({ ...x, error: null, loading: true }));
    radio
      .suggestions(force)
      .then((s) => setSuggest({ s, error: null, loading: false }))
      .catch((e) => {
        console.error("loading suggested stations failed", e);
        setSuggest((x) => ({ ...x, error: String(e), loading: false }));
      });
  }, []);
  useEffect(() => {
    loadSuggestions(false);
    // The core forgot its suggestions for the old country.
    return onCountryChange(() => loadSuggestions(false));
  }, [loadSuggestions]);

  // Suggestions leave out the user's own stations, and a station only once.
  const { forYou, popular } = useMemo(() => {
    const shown: Station[] = [...(mine?.favorites ?? []), ...(mine?.recents ?? [])];
    const fresh = (list: Station[], max: number) => {
      const picked: Station[] = [];
      for (const s of list) {
        if (picked.length < max && !shown.some((x) => sameStation(x, s))) {
          picked.push(s);
          shown.push(s);
        }
      }
      return picked;
    };
    const forYou = (suggest.s?.groups ?? []).map((g) => ({ ...g, stations: fresh(g.stations, 5) })).filter((g) => g.stations.length > 0);
    return { forYou, popular: fresh(suggest.s?.popular ?? [], 8) };
  }, [mine, suggest.s]);

  const all = useMemo(
    () => [playing, ...(mine?.favorites ?? []), ...(mine?.recents ?? []), ...forYou.flatMap((g) => g.stations), ...popular],
    [playing, mine, forYou, popular],
  );
  const onAir = useOnAir(all);
  const favorites = mine?.favorites ?? null;
  const favoriteRows = useMemo(
    () => (mostFirst ? byListening(mine?.favorites ?? [], settled?.stations ?? []) : (mine?.favorites ?? [])),
    [mostFirst, mine, settled],
  );

  async function pickOrder() {
    const current = mostFirst ? "listened" : "yours";
    try {
      const choice = await showMenu("Order of your favorites", null, FAVORITES_ORDERS.map((o) => ({ id: o.value, label: o.value === current ? `✓ ${o.label}` : o.label })));
      if (!choice || choice === current) return;
      if (latest) settle(latest);
      await setFavoritesByListening(choice === "listened");
    } catch (e) {
      fail("Changing the order of your favorites", e);
    }
  }

  return (
    <>
      {playing && (
        <>
          <div className="section-head">
            <h2 className="section-title">Now playing</h2>
          </div>
          <StationRows stations={[playing]} favorites={favorites} onAir={onAir} playing={playing} />
        </>
      )}
      <div className="section-head">
        <h2 className="section-title">Favorites</h2>
        <span>
          {(!mine || canArrange) && (
            <button className="link" disabled={!mine} aria-pressed={arranging} onClick={() => setArranging(!arranging)}>
              {arranging ? "Done" : "Arrange"}
            </button>
          )}
          <button className="link" onClick={() => setAdding(true)}>
            Add a station…
          </button>
        </span>
      </div>
      {error && <p className="error pad">Your stations couldn't be read: {error}</p>}
      {!mine && !error && <SkeletonRows count={3} />}
      {mine && mine.favorites.length === 0 && (
        <div className="pad">
          <p className="hint">Star a station to keep it here and on Home.</p>
          <button onClick={onDiscover}>Discover stations</button>
        </div>
      )}
      {many && (
        <div className="chips">
          <button className="chip" disabled={arranging || !latest} onClick={() => void pickOrder()}>
            {FAVORITES_ORDERS[mostFirst ? 1 : 0].label}
          </button>
        </div>
      )}
      {mine &&
        mine.favorites.length > 0 &&
        (arranging && canArrange ? (
          <ArrangeFavorites favorites={mine.favorites} onAir={onAir} playing={playing} />
        ) : (
          <StationRows stations={favoriteRows} favorites={favorites} onAir={onAir} playing={playing} />
        ))}
      {mine && mine.recents.length > 0 && (
        <>
          <div className="section-head">
            <h2 className="section-title">Recently played</h2>
          </div>
          <StationRows stations={mine.recents} favorites={favorites} onAir={onAir} playing={playing} />
        </>
      )}
      {mine && latest && settled && settled.stations.length > 0 && (
        <MostListened settled={settled} latest={latest} settle={settle} favorites={favorites} playing={playing} />
      )}
      {mine && !latest && <p className="error pad">How long you listened couldn't be read: {listeningError}</p>}
      {forYou.length > 0 && (
        <div className="section-head">
          <h2 className="section-title">For you</h2>
        </div>
      )}
      {forYou.map((g) => (
        <div key={g.tag}>
          <div className="section-head sub">
            <span>
              <span className="item-title">{g.label}</span>
              <span className="hint"> · {g.why}</span>
            </span>
            <button className="link" onClick={() => onGenre(g.tag)}>
              More
            </button>
          </div>
          <StationRows stations={g.stations} favorites={favorites} onAir={onAir} playing={playing} />
        </div>
      ))}
      {popular.length > 0 && (
        <>
          <div className="section-head">
            <h2 className="section-title">{suggest.s?.popularLabel || "Popular today"}</h2>
          </div>
          <StationRows stations={popular} favorites={favorites} onAir={onAir} playing={playing} />
        </>
      )}
      {suggest.loading && forYou.length === 0 && popular.length === 0 && (
        <>
          <div className="section-head">
            <h2 className="section-title">For you</h2>
          </div>
          <SkeletonRows count={5} />
        </>
      )}
      {suggest.error && forYou.length === 0 && popular.length === 0 && (
        <p className="error pad">
          {suggest.error}{" "}
          <button className="link" onClick={() => loadSuggestions(true)}>
            Try again
          </button>
        </p>
      )}
      {adding && <AddStation onClose={() => setAdding(false)} />}
    </>
  );
}

/** The stations listened to longest, this month or ever (#29). On screen the
 *  rows stay where they are (`settled`); only their times grow. */
function MostListened({
  settled,
  latest,
  settle,
  favorites,
  playing,
}: {
  settled: Listening;
  latest: Listening;
  settle: (l: Listening) => void;
  favorites: Station[] | null;
  playing?: Station | null;
}) {
  const fail = useFail();
  const [monthOnly, setMonthOnly] = useState(true);
  const rows = mostListened(settled.stations, latest.stations, monthOnly);
  const now = Date.now();
  const show = (month: boolean) => {
    settle(latest);
    setMonthOnly(month);
  };

  async function clear() {
    try {
      const choice = await showMenu("Clear how long you listened to each station?", "This can't be undone.", [{ id: "clear", label: "Clear listening time" }]);
      if (choice === "clear") settle(await clearListening());
    } catch (e) {
      fail("Clearing how long you listened", e);
    }
  }

  return (
    <>
      <div className="section-head">
        <h2 className="section-title">Most listened</h2>
        <button className="link" onClick={() => void clear()}>
          Clear
        </button>
      </div>
      <div className="chips">
        <button className={monthOnly ? "chip on" : "chip"} aria-pressed={monthOnly} onClick={() => show(true)}>
          This month
        </button>
        <button className={monthOnly ? "chip" : "chip on"} aria-pressed={!monthOnly} onClick={() => show(false)}>
          All time
        </button>
      </div>
      <p className="hint pad">{listenedTotal(latest.stations, monthOnly)}</p>
      <StationRows
        stations={rows.map((l) => l.station)}
        favorites={favorites}
        onAir={noOnAir}
        playing={playing}
        says={(s) => {
          const about = describe(s, now);
          const time = listenedText(rows.find((r) => r.station.id === s.id)!, monthOnly);
          return about === "Your station" ? time : `${time} \u00b7 ${about}`;
        }}
      />
    </>
  );
}

/** The favorites with handles to drag them by. A row stays where it was let
 *  go while the core keeps the move; the moves go to it one at a time. */
function ArrangeFavorites({ favorites, onAir, playing }: { favorites: Station[]; onAir: (s: Station) => OnAirSong | null; playing?: Station | null }) {
  const fail = useFail();
  const [list, setList] = useState(favorites);
  const moves = useRef({ waiting: 0, last: Promise.resolve() });
  const drag = useRowDrag(list.length, (from, to) => {
    const station = list[from];
    const next = movedRow(list, from, to);
    setList(next);
    const m = moves.current;
    m.waiting++;
    m.last = m.last
      .then(() => radio.moveFavorite(station.id, next[to - 1]?.id ?? null))
      .catch((e) => fail(`Moving "${station.name}"`, e))
      .then(() => {
        m.waiting--;
        // Read back as kept, which also undoes a move that failed.
        if (m.waiting === 0) radioChanged();
      });
  });
  const held = drag.from != null;
  useEffect(() => {
    if (!held && moves.current.waiting === 0) setList(favorites);
  }, [favorites, held]);
  return <StationRows stations={list} favorites={favorites} onAir={onAir} playing={playing} drag={drag} />;
}

/** "Add a station": a stream address or a .pls / .m3u file, and a name.
 *  Closed only by its own buttons (CLAUDE.md, modals). */
function AddStation({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { showNotice } = usePlayback();
  async function add() {
    if (!/^https?:\/\/[^\s/]+/i.test(url.trim())) {
      setError("Enter the station's stream address, starting with http:// or https://");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const s = await radio.add(url.trim(), name.trim() || null);
      radioChanged();
      showNotice({ kind: "info", text: `${s.name} is in your favorites.` });
      onClose();
    } catch (e) {
      console.error(`adding the station at ${url} failed`, e);
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <div className="modal-overlay">
      <form
        className="modal"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <h2>Add a station</h2>
        <p className="hint">A stream address, or a .pls / .m3u playlist file. Stations the directory lists get their name and logo from it.</p>
        <label>
          Stream address
          <input type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label>
          Name (optional)
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            {busy ? "Adding…" : "Add to favorites"}
          </button>
        </div>
      </form>
    </div>
  );
}

// ---- On air -----------------------------------------------------------------

/** On air rows a page at a time; a minute between loads (the service caches
 *  `/json/onair` that long); a song search asked once typing pauses. */
const AIR_PAGE = 100;
const AIR_EVERY_MS = 60 * 1000;
const AIR_FOUND_DELAY_MS = 600;
const noOnAir = (): OnAirSong | null => null;

interface Air {
  rows: AirEntry[];
  at: number;
  loading: boolean;
  error: string | null;
  /** The first load ended, well or not. */
  settled: boolean;
}

/** What the radio service found for the filter as a song search. */
interface Found {
  query: string;
  stations: Station[];
  loading: boolean;
  error: string | null;
}

const AIR_SHOWS: Record<AirShow, string> = { both: "On air and earlier", now: "On air now", earlier: "Played earlier" };
const NOT_ASKED: Found = { query: "", stations: [], loading: false, error: null };

/** What the stations the radio service watches play now, filtered as the
 *  user types; for a song or an artist, one list: below them come the others
 *  the service found playing it, then the ones that played it this week.
 *  Kept current every minute while it is on screen. */
function OnAirTab({ query: startQuery, visible }: { query?: string; visible: boolean }) {
  const fail = useFail();
  const active = usePageActive();
  const { mine } = useMine();
  const playing = usePlayingStation();
  const [air, setAir] = useState<Air>({ rows: [], at: 0, loading: true, error: null, settled: false });
  const [query, setQuery] = useState(startQuery ?? "");
  const [genre, setGenre] = useState("");
  const [sort, setSort] = useState<AirSort>("recent");
  const [show, setShow] = useState<AirShow>("both");
  const [shown, setShown] = useState(AIR_PAGE);
  const [found, setFound] = useState<Found>(NOT_ASKED);
  const [attempt, setAttempt] = useState(0);
  const q = query.trim();
  const searching = songQueryOk(q);

  const load = useCallback((force: boolean) => {
    setAir((a) => ({ ...a, loading: true, error: null }));
    radio
      .onAirList(force)
      .then((l) => setAir({ rows: l.rows, at: l.at, loading: false, error: null, settled: true }))
      .catch((e) => {
        console.error("loading what stations are playing failed", e);
        setAir((a) => ({ ...a, loading: false, error: String(e), settled: true }));
      });
  }, []);
  const opened = useRef(false);
  useEffect(() => {
    if (!active || !visible) return;
    // The song search goes along, or its stations would stay "on air" with a
    // song long over. (Its first ask is its own effect's.)
    const refresh = () => {
      load(false);
      setAttempt((n) => n + 1);
    };
    if (opened.current) refresh();
    else load(false);
    opened.current = true;
    const t = setInterval(refresh, AIR_EVERY_MS);
    return () => clearInterval(t);
  }, [active, visible, load]);

  // The song search: the first one (the page opened on it) and a repeat
  // (every minute, Refresh, Try again) at once, others once typing pauses. A repeat keeps
  // the stations on screen until its answer.
  const lastAsked = useRef<string | null>(null);
  useEffect(() => {
    const delay = lastAsked.current === null || lastAsked.current === q ? 0 : AIR_FOUND_DELAY_MS;
    lastAsked.current = q;
    if (!songQueryOk(q)) {
      setFound(NOT_ASKED);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      setFound((f) => ({ query: q, stations: f.query === q ? f.stations : [], loading: true, error: null }));
      radio
        .searchSongs(q)
        .then((stations) => live && setFound({ query: q, stations, loading: false, error: null }))
        .catch((e) => {
          console.error(`searching the stations that play "${q}" failed`, e);
          if (live) setFound((f) => ({ ...f, loading: false, error: String(e) }));
        });
    }, delay);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, attempt]);

  const hits = useMemo(() => filterAir(air.rows, query, genre, sort), [air.rows, query, genre, sort]);
  const genres = useMemo(() => airGenres(air.rows), [air.rows]);
  // The service's rows wait for the loaded ones, which go above them.
  const asked = searching && found.query === q;
  const drawn = asked && air.settled ? found.stations : null;
  const answered = drawn != null && (drawn.length > 0 || (!found.loading && !found.error));
  const list = useMemo(
    () => (searching ? airSearchList(hits, drawn ?? [], genre) : { now: hits.map(airStation), earlier: [] }),
    [searching, hits, drawn, genre],
  );
  const showing = searching ? show : "now";
  const all = showing === "now" ? list.now : showing === "earlier" ? list.earlier : [...list.now, ...list.earlier];
  const rows = all.slice(0, shown);
  const filtered = filterWords(query).length > 0 || !!genre;
  const waiting = searching ? !answered : air.loading && air.rows.length === 0;
  const refreshing = (air.loading && air.rows.length > 0) || (answered && found.loading);
  // One message for both: they fail together, and Try again asks what failed.
  const error = air.error ?? (asked ? found.error : null);
  const again = () => {
    if (air.error) load(true);
    if (asked && found.error) setAttempt((n) => n + 1);
  };
  const favorites = mine?.favorites ?? null;
  const showOptions: { value: AirShow; label: string }[] = [
    { value: "both", label: AIR_SHOWS.both },
    { value: "now", label: answered ? `${AIR_SHOWS.now} (${list.now.length})` : AIR_SHOWS.now },
    { value: "earlier", label: answered ? `${AIR_SHOWS.earlier} (${list.earlier.length})` : AIR_SHOWS.earlier },
  ];

  async function pick(title: string, options: { value: string; label: string }[], current: string, set: (v: string) => void) {
    try {
      const choice = await showMenu(title, null, options.map((o) => ({ id: `v:${o.value}`, label: o.value === current ? `✓ ${o.label}` : o.label })));
      if (choice) set(choice.slice(2));
    } catch (e) {
      fail(`Opening "${title}"`, e);
    }
  }
  const genreOptions = [
    { value: "", label: "Any genre" },
    ...(genre && !genres.some((g) => g.value === genre) ? [{ value: genre, label: capitalized(genre) }] : []),
    ...genres,
  ];
  const now = Date.now();

  return (
    <>
      <form className="pad-x" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <input
            type="search"
            enterKeyHint="search"
            placeholder="Filter by song, artist or station"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setShown(AIR_PAGE);
            }}
          />
        </div>
      </form>
      <div className="chips">
        <button
          className={genre ? "chip on" : "chip"}
          disabled={air.rows.length === 0}
          onClick={() => void pick("Genre", genreOptions, genre, (v) => (setGenre(v), setShown(AIR_PAGE)))}
        >
          {genre ? capitalized(genre) : "Any genre"}
        </button>
        <button className="chip" onClick={() => void pick("Sort by", AIR_SORTS, sort, (v) => (setSort(v as AirSort), setShown(AIR_PAGE)))}>
          {AIR_SORTS.find((o) => o.value === sort)?.label}
        </button>
        {searching && (
          <button
            className={show === "both" ? "chip" : "chip on"}
            onClick={() => void pick("Show", showOptions, show, (v) => (setShow(v as AirShow), setShown(AIR_PAGE)))}
          >
            {AIR_SHOWS[show]}
          </button>
        )}
      </div>
      <div className="section-head sub">
        {searching ? (
          // One line: the second count comes late and must not push the list.
          <span className="hint one-line">
            {air.rows.length || answered ? `${list.now.length} on air now${answered ? ` · ${list.earlier.length} earlier this week` : ""}` : "\u00a0"}
          </span>
        ) : (
          <span className="hint">
            {air.rows.length
              ? `${filtered ? `${hits.length} of ${air.rows.length} stations` : `${air.rows.length} stations playing a song now`}${air.at ? ` · updated ${formatWhen(air.at, now)}` : ""}`
              : "\u00a0"}
          </span>
        )}
        <button
          className="link"
          disabled={air.loading || refreshing}
          onClick={() => {
            load(true);
            if (searching && !found.loading) setAttempt((n) => n + 1);
          }}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {rows.length > 0 && <StationRows stations={rows} favorites={favorites} onAir={noOnAir} playing={playing} />}
      {error ? (
        <p className="error pad">
          {error}{" "}
          <button className="link" onClick={again}>
            Try again
          </button>
        </p>
      ) : waiting ? (
        // Where the service's rows land, unless they land on a later page.
        all.length < shown && <SkeletonRows count={rows.length ? 3 : 8} />
      ) : all.length > 0 ? null : searching ? (
        <p className="hint pad">
          {showing === "earlier" && list.now.length > 0 ? "No other station" : "No station"}
          {genre ? " in this genre" : ""}{" "}
          {showing === "now" ? `is playing “${q}” right now` : showing === "earlier" ? `played “${q}” in the last 7 days` : `is playing “${q}” now or played it in the last 7 days`}.
        </p>
      ) : air.rows.length > 0 ? (
        <p className="hint pad">No station is playing {filterWords(query).length ? `“${q}”` : "a song in this genre"} right now.</p>
      ) : (
        <p className="hint pad">No station is saying what it plays right now.</p>
      )}
      {all.length > shown && (
        <div className="more">
          <button className="secondary" onClick={() => setShown((n) => n + AIR_PAGE)}>
            Show more ({all.length - shown})
          </button>
        </div>
      )}
      <p className="hint pad">
        <i>The about 500 most played stations in the Radio Browser directory, from the Viboplr Radio service. Updated every few minutes; what they played is kept 7 days.</i>
      </p>
    </>
  );
}

// ---- Discover ---------------------------------------------------------------

interface Results {
  stations: Station[];
  more: boolean;
  loading: boolean;
  error: string | null;
}

const PAGE = 60;

/** Discover's lists from the directory, each loaded once: a tap on a chip
 *  joins a load under way, and one after a failure tries again. */
function useLists() {
  const loads = useRef(new Map<string, Promise<Choice[]>>());
  return useCallback((key: string, load: () => Promise<Choice[]>): Promise<Choice[]> => {
    const known = loads.current.get(key);
    if (known) return known;
    const p = load().catch((e) => {
      loads.current.delete(key);
      throw e;
    });
    loads.current.set(key, p);
    return p;
  }, []);
}

function DiscoverTab({ genre: startGenre, similarTo, onSongs }: { genre?: string; similarTo?: Station; onSongs: (query: string) => void }) {
  const fail = useFail();
  const { mine } = useMine();
  const playing = usePlayingStation();
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const [genre, setGenre] = useState(startGenre ?? "");
  // Kept by the core; null until read, and nothing is searched before.
  const [kept, setKept] = useState<{ country: string; language: string } | null>(null);
  const country = kept?.country ?? "";
  const language = kept?.language ?? "";
  const [region, setRegion] = useState("");
  const [minBitrate, setMinBitrate] = useState(0);
  const [order, setOrder] = useState("clickcount");
  const [similar, setSimilar] = useState<{ id: string; name: string; tags: string[] } | null>(
    similarTo?.tags.length ? { id: similarTo.id, name: similarTo.name, tags: similarTo.tags.slice(0, 2) } : null,
  );
  const [countries, setCountries] = useState<Choice[]>([]);
  const list = useLists();
  const [results, setResults] = useState<Results>({ stations: [], more: false, loading: true, error: null });
  const seq = useRef(0);
  // Where "Show more" goes on from, and the tags "More like this" settled on.
  const nextOffset = useRef(0);
  const similarNow = useRef(similar);
  similarNow.current = similar;
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    radio
      .settings()
      .then((s) => setKept((k) => k ?? s))
      .catch((e) => {
        console.error("reading the radio country and language failed", e);
        setKept((k) => k ?? { country: "", language: "" });
      });
  }, []);

  // The lists load ahead of the first tap. One that fails leaves its filter
  // on Any and the search alone; its chip tries again and says so.
  const loadCountries = useCallback(
    () =>
      list("countries", radio.countries).then((l) => {
        setCountries(l);
        return l;
      }),
    [list],
  );
  const loadLanguages = useCallback(() => list("languages", radio.languages), [list]);
  const loadRegions = useCallback((of: string) => list(`regions:${of}`, () => radio.regions(of)), [list]);
  useEffect(() => {
    loadCountries().catch((e) => console.error("loading the country list failed", e));
    loadLanguages().catch((e) => console.error("loading the language list failed", e));
  }, [loadCountries, loadLanguages, attempt]);
  useEffect(() => {
    if (country) loadRegions(country).catch((e) => console.error(`loading the regions of ${country} failed`, e));
  }, [loadRegions, country, attempt]);

  const filters: Filters = {
    query: similar ? "" : query,
    genre: similar ? "" : genre,
    country,
    state: region,
    language,
    minBitrate,
    order,
    similarTags: similar?.tags ?? [],
  };

  const search = useCallback(
    async (append: boolean) => {
      if (!kept) return;
      const mineSeq = ++seq.current;
      setResults((r) => ({ ...r, loading: true, error: null, ...(append ? {} : { stations: [], more: false }) }));
      try {
        const offset = append ? nextOffset.current : 0;
        const like = similarNow.current;
        const page = await radio.search(
          { query: like ? "" : query, genre: like ? "" : genre, country, state: region, language, minBitrate, order, similarTags: like?.tags ?? [] },
          offset,
          like?.id ?? null,
        );
        if (mineSeq !== seq.current) return;
        if (like && page.similarTags.length !== like.tags.length) setSimilar({ ...like, tags: page.similarTags });
        nextOffset.current = offset + PAGE;
        setResults((r) => ({
          stations: append ? dedupe([...r.stations, ...page.stations]) : page.stations,
          more: page.more,
          loading: false,
          error: null,
        }));
      } catch (e) {
        console.error("searching stations failed", e);
        if (mineSeq === seq.current) setResults((r) => ({ ...r, loading: false, error: String(e) }));
      }
    },
    // The tags "More like this" settled on don't search again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, genre, kept, region, minBitrate, order, similar?.id],
  );
  useEffect(() => {
    void search(false);
  }, [search, attempt]);

  const onAir = useOnAir(results.stations);

  // The latest tap is the one whose sheet opens, if its chip is still on screen.
  const tap = useRef(0);
  async function pick(title: string, options: Choice[], current: string, set: (v: string) => void) {
    tap.current++;
    try {
      const choice = await showMenu(title, null, options.map((o) => ({ id: `v:${o.value}`, label: o.value === current ? `✓ ${o.label}` : o.label })));
      if (choice) set(choice.slice(2));
    } catch (e) {
      fail(`Opening "${title}"`, e);
    }
  }
  /** `pick` from one of the directory's lists, `any` first. */
  async function pickListed(chip: HTMLElement, title: string, what: string, load: () => Promise<Choice[]>, any: string, current: Choice | null, set: (v: string) => void) {
    const mineTap = ++tap.current;
    let options: Choice[];
    try {
      options = await waitOn(chip, load);
    } catch (e) {
      fail(`Loading the ${what}`, e);
      // What is set can still be taken off.
      if (!current) return;
      options = [];
    }
    if (mineTap !== tap.current || chip.offsetParent === null) return;
    const known = !current || options.some((o) => o.value === current.value);
    await pick(title, [{ value: "", label: any }, ...(known ? [] : [current]), ...options], current?.value ?? "", set);
  }

  function pickCountry(v: string) {
    if (v === country) return;
    setKept((k) => ({ language: k?.language ?? "", country: v }));
    setRegion(""); // one of the other country's
    radio
      .setCountry(v)
      .then(countryChanged)
      .catch((e) => fail("Keeping the country", e));
  }
  function pickLanguage(v: string) {
    if (v === language) return;
    setKept((k) => ({ country: k?.country ?? "", language: v }));
    radio.setLanguage(v).catch((e) => fail("Keeping the language", e));
  }
  function clearFilters() {
    tap.current++; // a sheet still waiting on its list doesn't open over this
    setGenre("");
    setRegion("");
    setMinBitrate(0);
    setKept({ country: "", language: "" });
    if (country) {
      radio
        .setCountry("")
        .then(countryChanged)
        .catch((e) => fail("Keeping the country", e));
    }
    if (language) radio.setLanguage("").catch((e) => fail("Keeping the language", e));
  }

  const label = (list: { value: string; label: string }[], v: string, fallback: string) => list.find((o) => o.value === v)?.label ?? fallback;
  const genreOptions = [{ value: "", label: "Any genre" }, ...[...(genre && !GENRES.includes(genre) ? [genre] : []), ...GENRES].map((g) => ({ value: g, label: capitalized(g) }))];
  const countryLabel = label(countries, country, country);
  // A name search for what is really a song or an artist: offer On air.
  const askSong = !similar && songQueryOk(query) && !results.loading;

  return (
    <>
      <form
        className="pad-x"
        onSubmit={(e) => {
          e.preventDefault();
          setSimilar(null);
          setQuery(typed.trim());
        }}
      >
        <div className="field">
          <input
            type="search"
            enterKeyHint="search"
            placeholder="Search stations by name"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
      </form>
      <div className="chips">
        <button className={genre ? "chip on" : "chip"} onClick={() => void pick("Genre", genreOptions, genre, (v) => (setSimilar(null), setGenre(v)))}>
          {genre ? capitalized(genre) : "Any genre"}
        </button>
        <button
          className={language ? "chip on" : "chip"}
          disabled={!kept}
          onClick={(e) =>
            void pickListed(e.currentTarget, "Language", "languages", loadLanguages, "Any language", language ? { value: language, label: capitalized(language) } : null, pickLanguage)
          }
        >
          {language ? capitalized(language) : "Any language"}
        </button>
        <button
          className={country ? "chip on" : "chip"}
          disabled={!kept}
          onClick={(e) =>
            void pickListed(e.currentTarget, "Country", "countries", loadCountries, "Any country", country ? { value: country, label: countryLabel } : null, pickCountry)
          }
        >
          {country ? countryLabel : "Any country"}
        </button>
        <button className={minBitrate ? "chip on" : "chip"} onClick={() => void pick("Quality", QUALITIES, String(minBitrate), (v) => setMinBitrate(Number(v)))}>
          {label(QUALITIES, String(minBitrate), "Any quality")}
        </button>
        <button className="chip" onClick={() => void pick("Sort by", ORDERS, order, setOrder)}>
          {label(ORDERS, order, "Most played")}
        </button>
        {/* Last, so it pushes nothing when it appears. */}
        {country && (
          <button
            className={region ? "chip on" : "chip"}
            onClick={(e) =>
              void pickListed(e.currentTarget, "Region", "regions", () => loadRegions(country), "Any region", region ? { value: region, label: region } : null, setRegion)
            }
          >
            {region || "Any region"}
          </button>
        )}
      </div>
      {similar && (
        <div className="section-head sub">
          <span className="hint">
            Stations like “{similar.name}”: {similar.tags.join(", ")}
          </span>
          <button className="link" onClick={() => setSimilar(null)}>
            Show all stations
          </button>
        </div>
      )}
      {results.stations.length > 0 && <StationRows stations={results.stations} favorites={mine?.favorites ?? null} onAir={onAir} playing={playing} />}
      {results.error ? (
        <p className="error pad">
          {results.error}{" "}
          <button className="link" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : results.loading ? (
        <SkeletonRows count={results.stations.length ? 2 : 8} />
      ) : results.stations.length === 0 ? (
        <>
          <p className="hint pad">{nothingFound(filters)}</p>
          {isFiltered(filters) && (
            <div className="more">
              <button className="secondary" onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          )}
        </>
      ) : (
        results.more && (
          <div className="more">
            <button className="secondary" onClick={() => void search(true)}>
              Show more
            </button>
          </div>
        )
      )}
      {askSong && (
        <div className="hand-off pad">
          <span className="hint">Looking for a song or an artist?</span>
          <button className="link" onClick={() => onSongs(query)}>
            Find stations playing “{query}”
          </button>
        </div>
      )}
    </>
  );
}

function dedupe(stations: Station[]): Station[] {
  const seen = new Set<string>();
  return stations.filter((s) => {
    const key = s.url.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---- Songs heard ------------------------------------------------------------

const HEARD_SHOWN = 200;

export function HeardTab({ station }: { station?: Station }) {
  const fail = useFail();
  const [heard, setHeard] = useState<{ songs: HeardSong[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const playSong = usePlaySong();
  const songMenu = useSongMenu();

  const urls = station ? stationUrls(station).join("\n") : null;
  const load = useCallback(() => {
    radio
      .heard(HEARD_SHOWN, urls == null ? null : urls.split("\n"), station?.name)
      .then((h) => {
        setHeard(h);
        setError(null);
      })
      .catch((e) => {
        console.error("reading the songs heard failed", e);
        setError(String(e));
      });
  }, [urls, station?.name]);
  useEffect(() => {
    load();
    return onHeard(load);
  }, [load]);

  async function clear() {
    try {
      const choice = await showMenu("Clear the list of songs you heard?", null, [{ id: "clear", label: "Clear list" }]);
      if (choice !== "clear") return;
      await radio.clearHeard();
      load();
    } catch (e) {
      fail("Clearing the songs heard", e);
    }
  }

  if (error) return <p className="error pad">The songs heard couldn't be read: {error}</p>;
  if (!heard) return station ? <SkeletonRows count={4} art="none" /> : <SkeletonText lines={6} />;
  if (heard.songs.length === 0) {
    return <p className="hint pad">{station ? "No songs heard on this station yet." : "Songs your stations play are listed here, when the station says what it is playing."}</p>;
  }
  const now = Date.now();
  return (
    <>
      {!station && (
        <div className="section-head sub">
          <span className="hint">
            {heard.total} {heard.total === 1 ? "song" : "songs"}
          </span>
          <button className="link" onClick={() => void clear()}>
            Clear list
          </button>
        </div>
      )}
      <ul className="list">
        {heard.songs.map((h) => (
          <li key={h.at}>
            <button className="item" onClick={() => void playSong(h)} {...longPress(() => void songMenu(h))}>
              <span className="item-text">
                <span className="item-title">{h.title}</span>
                <span className="hint">{[h.artist, station ? null : h.station, formatWhen(h.at, now)].filter(Boolean).join(" · ")}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A song a station played is a song, not the station's recording of it: it
 *  plays from the library, found through the core's folded match. */
export function usePlaySong() {
  const p = usePlayback();
  const fail = useFail();
  return useCallback(
    async (h: { title: string; artist: string }) => {
      try {
        const hits = await invoke<{ id: number }[]>("find_tracks_by_metadata", { title: h.title, artistName: h.artist, albumName: null });
        if (hits.length === 0) {
          p.showNotice({ kind: "info", text: `“${h.title}” isn't in your library.` });
          return;
        }
        await p.play([hits[0].id], 0);
      } catch (e) {
        fail(`Playing “${h.title}”`, e);
      }
    },
    [p, fail],
  );
}

/** The long-press sheet of a song a station played or plays (songs heard,
 *  what a station played, the queue, Now Playing). */
export function useSongMenu() {
  const playSong = usePlaySong();
  const nav = useNav();
  const fail = useFail();
  return useCallback(
    async (h: { title: string; artist: string }) => {
      const artist = creditedArtist(h.artist);
      try {
        const choice = await showMenu(h.title, h.artist, [
          { id: "play", label: "Play this song" },
          { id: "search", label: "Search for it" },
          ...airMenuItems(artist),
        ]);
        if (choice === "play") await playSong(h);
        else if (choice === "search") nav.push({ kind: "search", query: `${h.artist} ${h.title}` });
        else if (choice === "on-air") nav.push(airPage(artist!));
      } catch (e) {
        fail(`Opening the menu of "${h.title}"`, e);
      }
    },
    [playSong, nav, fail],
  );
}
