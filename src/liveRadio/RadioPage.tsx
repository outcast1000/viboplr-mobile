// Live radio's own page: Home (the station playing, favorites, recently
// played, stations for you, popular ones), Discover (the directory by name,
// genre, country, or by a song a station plays) and Songs heard. Mobile's
// native take on the Live Radio plugin's screen (v0.5.0).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { longPress, showMenu } from "../ui/menu";
import { SkeletonRows, SkeletonText } from "../ui/Skeleton";
import {
  capitalized,
  formatWhen,
  GENRES,
  ORDERS,
  radio,
  sameStation,
  SEARCH_BY,
  songQueryOk,
  type Country,
  type HeardSong,
  type RadioTab,
  type SearchBy,
  type Station,
  type Suggestions,
} from "./api";
import { onHeard, radioChanged, useFail, useMine, useOnAir, usePlayingStation } from "./hooks";
import { StationRows } from "./StationRows";

const TABS: { id: RadioTab; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "discover", label: "Discover" },
  { id: "heard", label: "Songs heard" },
];

export function RadioPage({ tab: initialTab, genre, similarTo }: { tab?: RadioTab; genre?: string; similarTo?: Station }) {
  const [tab, setTab] = useState<RadioTab>(initialTab ?? "home");
  // Discover opens on a genre or "More like this" from elsewhere, or from Home's "More".
  const [discoverFrom, setDiscoverFrom] = useState<{ genre?: string; similarTo?: Station; n: number }>({ genre, similarTo, n: 0 });
  const [shown, setShown] = useState<Set<RadioTab>>(() => new Set([initialTab ?? "home"]));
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
        {shown.has("home") && (
          <HomeTab
            onGenre={(g) => {
              setDiscoverFrom((d) => ({ genre: g, n: d.n + 1 }));
              open("discover");
            }}
            onDiscover={() => open("discover")}
          />
        )}
      </div>
      <div hidden={tab !== "discover"}>{shown.has("discover") && <DiscoverTab key={discoverFrom.n} genre={discoverFrom.genre} similarTo={discoverFrom.similarTo} />}</div>
      <div hidden={tab !== "heard"}>{shown.has("heard") && <HeardTab />}</div>
    </section>
  );
}

// ---- Home -------------------------------------------------------------------

function HomeTab({ onGenre, onDiscover }: { onGenre: (tag: string) => void; onDiscover: () => void }) {
  const { mine, error } = useMine();
  const playing = usePlayingStation();
  const [adding, setAdding] = useState(false);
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
  useEffect(() => loadSuggestions(false), [loadSuggestions]);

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
        <button className="link" onClick={() => setAdding(true)}>
          Add a station…
        </button>
      </div>
      {error && <p className="error pad">Your stations couldn't be read: {error}</p>}
      {!mine && !error && <SkeletonRows count={3} />}
      {mine && mine.favorites.length === 0 && (
        <div className="pad">
          <p className="hint">Star a station to keep it here and on Home.</p>
          <button onClick={onDiscover}>Discover stations</button>
        </div>
      )}
      {mine && mine.favorites.length > 0 && <StationRows stations={mine.favorites} favorites={favorites} onAir={onAir} playing={playing} />}
      {mine && mine.recents.length > 0 && (
        <>
          <div className="section-head">
            <h2 className="section-title">Recently played</h2>
          </div>
          <StationRows stations={mine.recents} favorites={favorites} onAir={onAir} playing={playing} />
        </>
      )}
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

// ---- Discover ---------------------------------------------------------------

interface Results {
  stations: Station[];
  more: boolean;
  loading: boolean;
  error: string | null;
}

const PAGE = 60;

function DiscoverTab({ genre: startGenre, similarTo }: { genre?: string; similarTo?: Station }) {
  const fail = useFail();
  const { mine } = useMine();
  const playing = usePlayingStation();
  const [by, setBy] = useState<SearchBy>("name");
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const [genre, setGenre] = useState(startGenre ?? "");
  const [country, setCountry] = useState<string | null>(null);
  const [order, setOrder] = useState("clickcount");
  const [similar, setSimilar] = useState<{ id: string; name: string; tags: string[] } | null>(
    similarTo?.tags.length ? { id: similarTo.id, name: similarTo.name, tags: similarTo.tags.slice(0, 2) } : null,
  );
  const [countries, setCountries] = useState<Country[]>([]);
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
      .then((s) => setCountry((c) => c ?? s.country))
      .catch((e) => {
        console.error("reading the radio country failed", e);
        setCountry((c) => c ?? "");
      });
    radio
      .countries()
      .then(setCountries)
      .catch((e) => console.error("loading the country list failed", e));
  }, []);

  const search = useCallback(
    async (append: boolean) => {
      if (country === null) return;
      const mineSeq = ++seq.current;
      setResults((r) => ({ ...r, loading: true, error: null, ...(append ? {} : { stations: [], more: false }) }));
      try {
        if (by !== "name") {
          const found = songQueryOk(query) ? await radio.searchSongs(by, query) : [];
          if (mineSeq === seq.current) setResults({ stations: found, more: false, loading: false, error: null });
          return;
        }
        const offset = append ? nextOffset.current : 0;
        const like = similarNow.current;
        const page = await radio.search(
          { query: like ? "" : query, genre: like ? "" : genre, country, order, similarTags: like?.tags ?? [] },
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
    [by, query, genre, country, order, similar?.id],
  );
  useEffect(() => {
    void search(false);
  }, [search, attempt]);

  const onAir = useOnAir(results.stations);

  async function pick(title: string, options: { value: string; label: string }[], current: string, set: (v: string) => void) {
    try {
      const choice = await showMenu(title, null, options.map((o) => ({ id: `v:${o.value}`, label: o.value === current ? `✓ ${o.label}` : o.label })));
      if (choice) set(choice.slice(2));
    } catch (e) {
      fail(`Opening "${title}"`, e);
    }
  }

  const label = (list: { value: string; label: string }[], v: string, fallback: string) => list.find((o) => o.value === v)?.label ?? fallback;
  const genreOptions = [{ value: "", label: "Any genre" }, ...[...(genre && !GENRES.includes(genre) ? [genre] : []), ...GENRES].map((g) => ({ value: g, label: capitalized(g) }))];
  const countryOptions = [{ value: "", label: "Any country" }, ...countries];
  const bySong = by !== "name";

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
            placeholder={bySong ? "A song or an artist, e.g. Daft Punk" : "Search stations by name"}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
      </form>
      <div className="chips">
        <button className="chip" onClick={() => void pick("Search", SEARCH_BY, by, (v) => (setSimilar(null), setBy(v as SearchBy)))}>
          {label(SEARCH_BY, by, "Station name")}
        </button>
        {!bySong && (
          <>
            <button className={genre ? "chip on" : "chip"} onClick={() => void pick("Genre", genreOptions, genre, (v) => (setSimilar(null), setGenre(v)))}>
              {genre ? capitalized(genre) : "Any genre"}
            </button>
            <button
              className={country ? "chip on" : "chip"}
              disabled={country === null}
              onClick={() =>
                void pick("Country", countryOptions, country ?? "", (v) => {
                  setCountry(v);
                  radio.setCountry(v).catch((e) => fail("Keeping the country", e));
                })
              }
            >
              {country ? label(countryOptions, country, country) : "Any country"}
            </button>
            <button className="chip" onClick={() => void pick("Sort by", ORDERS, order, setOrder)}>
              {label(ORDERS, order, "Most played")}
            </button>
          </>
        )}
      </div>
      {!bySong && similar && (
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
      ) : bySong && !songQueryOk(query) ? (
        <p className="hint pad">
          {by === "now"
            ? "Type a song or an artist to find the stations playing it right now."
            : "Type a song or an artist to find the stations that played it in the last 7 days."}
        </p>
      ) : results.stations.length === 0 ? (
        <p className="hint pad">
          {bySong
            ? by === "now"
              ? `No station is playing “${query}” right now.`
              : `No station played “${query}” in the last 7 days.`
            : similar
              ? `No other stations share these tags${country ? " in this country" : ""}.`
              : "No stations match. Try another name, genre or country."}
          {by === "now" && songQueryOk(query) && (
            <>
              {" "}
              <button className="link" onClick={() => setBy("plays")}>
                Played this week
              </button>
            </>
          )}
        </p>
      ) : (
        results.more && (
          <div className="more">
            <button className="secondary" onClick={() => void search(true)}>
              Show more
            </button>
          </div>
        )
      )}
      {bySong && (
        <p className="hint pad">
          <i>
            Covers about 500 of the most played stations in the directory
            {by === "now" ? ", and stations people listened to in the last few minutes" : ""}. From the Viboplr Radio service.
          </i>
        </p>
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
  const playSong = usePlayHeardSong();
  const nav = useNav();

  const load = useCallback(() => {
    radio
      .heard(HEARD_SHOWN, station?.url, station?.name)
      .then((h) => {
        setHeard(h);
        setError(null);
      })
      .catch((e) => {
        console.error("reading the songs heard failed", e);
        setError(String(e));
      });
  }, [station?.url, station?.name]);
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

  async function menu(h: HeardSong) {
    try {
      const choice = await showMenu(h.title, h.artist, [
        { id: "play", label: "Play this song" },
        { id: "search", label: "Search for it" },
      ]);
      if (choice === "play") await playSong(h);
      else if (choice === "search") nav.push({ kind: "search", query: `${h.artist} ${h.title}` });
    } catch (e) {
      fail(`Opening the menu of "${h.title}"`, e);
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
            <button className="item" onClick={() => void playSong(h)} {...longPress(() => void menu(h))}>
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

/** A song heard is a song, not the station's recording of it: it plays from
 *  the library, found through the core's folded match. */
function usePlayHeardSong() {
  const p = usePlayback();
  const fail = useFail();
  return useCallback(
    async (h: HeardSong) => {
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
