import { useEffect, useRef, useState, type ReactNode } from "react";
import { searchKind, type Track } from "../library/api";
import { AlbumShelf, useLoad } from "../library/Lists";
import { ContinueCard } from "./ContinueCard";
import { keptContinue, preloadContinue } from "./continue";
import { LiveRadioShelf } from "../liveRadio/LiveRadio";
import { LibraryItems } from "./LibraryItems";
import { useNav } from "../nav";
import { usePageReturns } from "../ui/PageFrame";
import { Art } from "../player/Art";
import { usePlayback } from "../player/PlayerContext";
import { pickRadioSeeds, useRadio } from "../radio/radio";
import { coerceSeedCooldown, rememberShownSeeds } from "../radio/radioSeedCooldown";
import { HeartIcon, HistoryIcon, PersonIcon, SearchIcon } from "../ui/icons";
import { ShelfHead } from "../ui/ShelfHead";
import {
  decades,
  FORGOTTEN_MIX_COUNT,
  forgottenMixes,
  forgottenMixName,
  homeMixes,
  madeForYou,
  picksAreStale,
  MIX_SIZE,
  RADIO_STATION_COUNT,
  trackCountLabel,
  YOUR_LISTS_SIZE,
  yourLists,
  type HomeMix,
  type YourLists,
} from "./api";

const COOLDOWN_KEY = "vibo.home.radioSeedCooldown";
/** Your library's heading, which the totals under search scroll to. */
const LIBRARY_ID = "home-library";

/** Home, the app's one root screen, ordered from "play something now" to
 *  "find something yourself": search on top (with the library's totals, a
 *  way down to the library), what another device left to continue, Live
 *  radio, then the stations, mixes and lists made from the library (Stations
 *  from your library, then the desktop's shelves in the desktop's order: Made
 *  for you, Your lists, Discover by decade, Forgotten favorites; then
 *  Recently added), and last Your library (browse, Liked songs, History,
 *  Downloads). With no server: Live radio, then the offer to add one. A shelf
 *  with nothing to show is left out; one that fails says so on its own shelf. */
export function Home() {
  const nav = useNav();
  // Home stays mounted under the pages pushed over it. Back on screen it reads
  // the library's facts again, quietly; what it picked at random stays.
  const returns = usePageReturns();
  const [picks, setPicks] = useState(0);
  const totals = useLoad(
    () => Promise.all([searchKind({ entity: "tracks", limit: 1 }), searchKind({ entity: "albums", limit: 1 })]),
    "library totals",
    [returns],
    true,
  );
  const newest = useLoad(() => searchKind({ entity: "albums", sort: "added", sortDir: "desc", limit: 14 }), "newest albums", [returns], true);
  const lists = useLoad(() => yourLists(YOUR_LISTS_SIZE), "your lists", [returns], true);
  const mixes = useLoad(homeMixes, "home mixes", [picks], true);
  const forgotten = useLoad(() => forgottenMixes(FORGOTTEN_MIX_COUNT, MIX_SIZE), "forgotten favorites", [picks], true);
  const tracks = totals.data?.[0].total ?? null;
  // The Continue card sits at the top: Home draws the shelves once it knows
  // whether there is a kept session, so the card never pushes them down.
  const [continueRead, setContinueRead] = useState(() => keptContinue() !== undefined);
  useEffect(() => {
    if (!continueRead) void preloadContinue().then(() => setContinueRead(true));
  }, [continueRead]);
  const picked = useRef<{ at: number; tracks: number } | null>(null);
  useEffect(() => {
    if (tracks == null) return;
    const now = Date.now();
    if (!picked.current) {
      picked.current = { at: now, tracks };
    } else if (picksAreStale(picked.current, tracks, now)) {
      picked.current = { at: now, tracks };
      setPicks((n) => n + 1);
    }
  }, [returns, tracks]);
  const albums = newest.data?.albums ?? [];

  return (
    <section>
      <div className="page-head search-head-home">
        <button className="field" onClick={() => nav.push({ kind: "search" })}>
          <SearchIcon size={20} />
          <span>Search music and radio</span>
        </button>
        <button className="avatar" aria-label="Settings and servers" onClick={() => nav.push({ kind: "settings" })}>
          <PersonIcon />
        </button>
      </div>
      {tracks != null && tracks > 0 && (
        <button
          className="hint field-note pad-x library-jump"
          onClick={() => document.getElementById(LIBRARY_ID)?.scrollIntoView({ behavior: "smooth", block: "start" })}
        >
          {tracks.toLocaleString()} tracks · {totals.data![1].total.toLocaleString()} albums · works offline ·{" "}
          <span className="accent">Your library</span>
        </button>
      )}
      {totals.error && <p className="error pad">{totals.error}</p>}
      {!totals.data && !totals.error && <p className="hint pad">Loading…</p>}
      {tracks === 0 && (
        <>
          <LiveRadioShelf popular />
          <h2 className="section-title">Your own music</h2>
          <div className="empty-card">
            <p>Have a music server? Add a Subsonic or Jellyfin server to play it here. Your library syncs to this phone, so it opens fast and works offline.</p>
            <button onClick={() => nav.push({ kind: "settings", section: "servers" })}>Add a server</button>
          </div>
        </>
      )}
      {tracks != null && tracks > 0 && continueRead && (
        <>
          <ContinueCard initial={keptContinue() ?? null} />
          <LiveRadioShelf />
          <RadioShelf picks={picks} />
          <MixShelf title="Made for you" subtitle="Mixes from your listening" mixes={mixes.data ? madeForYou(mixes.data) : null} error={mixes.error} />
          <ListsShelf lists={lists.data} error={lists.error} />
          <MixShelf
            title="Discover by decade"
            subtitle="A mix for each decade in your library"
            mixes={mixes.data ? decades(mixes.data) : null}
            error={mixes.error}
          />
          <MixShelf
            title="Forgotten favorites"
            subtitle="Old favorites you haven’t played in a while"
            mixes={forgotten.data?.map((m, i) => ({ id: i, name: forgottenMixName(m.tag), kind: "forgotten", tracks: m.tracks })) ?? null}
            error={forgotten.error}
          />
          {(newest.error || albums.length > 0) && <ShelfHead title="Recently added" subtitle="Albums new to your library" />}
          {newest.error && <p className="error pad">Couldn't load recently added albums: {newest.error}</p>}
          {albums.length > 0 && <AlbumShelf albums={albums} />}
          <ShelfHead id={LIBRARY_ID} title="Your library" subtitle="Browse everything, and what you liked, played and downloaded" />
          <LibraryItems />
        </>
      )}
    </section>
  );
}

const LISTS_SUB = "Lists from your plays and likes";

/** The desktop's "Your lists" as a shelf: each tile plays its list. */
function ListsShelf({ lists, error }: { lists: YourLists | null; error: string | null }) {
  const playback = usePlayback();
  if (error) {
    return (
      <>
        <ShelfHead title="Your lists" subtitle={LISTS_SUB} />
        <p className="error pad">Couldn't load your lists: {error}</p>
      </>
    );
  }
  if (!lists) return null;
  // The desktop's cards (useHome.ts YOUR_LISTS), named as there; the subtitle
  // is the track count, as on the desktop.
  const tiles: { key: string; title: string; tracks: Track[]; icon: ReactNode; color: string }[] = [
    { key: "latest", title: "Latest additions", tracks: lists.latest_additions, icon: <SearchIcon size={40} />, color: "#2e5c4a" },
    { key: "most30", title: "Most played · 30 days", tracks: lists.most_played_30d, icon: <HistoryIcon size={40} />, color: "#5c4a2e" },
    { key: "most", title: "Most played · all time", tracks: lists.most_played, icon: <HistoryIcon size={40} />, color: "#4a2e5c" },
    { key: "recentLiked", title: "Recently liked", tracks: lists.recently_liked, icon: <HeartIcon filled size={40} />, color: "#5a3a1a" },
    { key: "randomLiked", title: "Random liked", tracks: lists.random_liked, icon: <HeartIcon size={40} />, color: "#5c2e3f" },
    { key: "never", title: "Never played", tracks: lists.never_played, icon: <PersonIcon size={40} />, color: "#3f3f5e" },
  ];
  const shown = tiles.filter((t) => t.tracks.length > 0);
  const failed = lists.failed.length > 0 && <p className="error pad">Couldn't load {lists.failed.join(", ")}.</p>;
  if (shown.length === 0) {
    return failed ? (
      <>
        <ShelfHead title="Your lists" subtitle={LISTS_SUB} />
        {failed}
      </>
    ) : null;
  }
  return (
    <>
      <ShelfHead title="Your lists" subtitle={LISTS_SUB} />
      {failed}
      <div className="shelf">
        {shown.map((t) => (
          <button key={t.key} className="tile" onClick={() => void playback.play(t.tracks.map((x) => x.id), 0)}>
            <span className="mix-art">
              <span className="tile-art list-art" style={{ background: `linear-gradient(160deg, ${t.color}, var(--surface))` }}>
                {t.icon}
              </span>
              <span className="mix-name">{t.title}</span>
            </span>
            <span className="hint tile-sub">{trackCountLabel(t.tracks.length)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** Stations from songs you'll like (`pick_radio_seeds`); a seed shown on the
 *  last refreshes is cooled down so the row changes (desktop rule). */
function RadioShelf({ picks }: { picks: number }) {
  const startRadio = useRadio();
  const [seeds, setSeeds] = useState<Track[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    let exclude: number[] = [];
    try {
      exclude = coerceSeedCooldown(JSON.parse(localStorage.getItem(COOLDOWN_KEY) ?? "[]"));
    } catch (e) {
      console.error("reading the radio seed cooldown failed", e);
    }
    pickRadioSeeds(RADIO_STATION_COUNT, exclude)
      .then((s) => {
        if (!live) return;
        setSeeds(s);
        setError(null);
        try {
          localStorage.setItem(COOLDOWN_KEY, JSON.stringify(rememberShownSeeds(exclude, s.map((t) => t.id), RADIO_STATION_COUNT)));
        } catch (e) {
          console.error("saving the radio seed cooldown failed", e);
        }
      })
      .catch((e) => {
        console.error("picking radio seeds failed", e);
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [picks]);

  if (!error && (!seeds || seeds.length === 0)) return null;
  return (
    <>
      <ShelfHead title="Stations from your library" subtitle="Endless radio spun from songs you’ll like" />
      {error && <p className="error pad">Couldn't pick radio stations: {error}</p>}
      <div className="shelf">
        {(seeds ?? []).map((t) => (
          <button
            key={t.id}
            className="tile"
            disabled={starting != null}
            onClick={() => {
              setStarting(t.id);
              void startRadio({ title: t.title, artist: t.artist_name }).finally(() => setStarting(null));
            }}
          >
            <Art trackId={t.id} px={512} className="tile-art round" />
            <span className="tile-title">{starting === t.id ? "Starting…" : t.title}</span>
            <span className="hint tile-sub">{t.artist_name ?? ""}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** Mix cards: a tap plays the mix from the top. */
function MixShelf({ title, subtitle, mixes, error }: { title: string; subtitle?: string; mixes: HomeMix[] | null; error: string | null }) {
  const playback = usePlayback();
  if (error) {
    return (
      <>
        <ShelfHead title={title} subtitle={subtitle} />
        <p className="error pad">Couldn't load {title}: {error}</p>
      </>
    );
  }
  const shown = (mixes ?? []).filter((m) => m.tracks.length > 0);
  if (shown.length === 0) return null;
  return (
    <>
      <ShelfHead title={title} subtitle={subtitle} />
      <div className="shelf">
        {shown.map((m) => {
          const artists = [...new Set(m.tracks.map((t) => t.artist_name).filter(Boolean))].slice(0, 3).join(", ");
          return (
            <button key={`${m.kind}:${m.id}`} className="tile" onClick={() => void playback.play(m.tracks.map((t) => t.id), 0)}>
              <span className="mix-art">
                <Art trackId={m.tracks[0].id} px={512} className="tile-art" />
                <span className="mix-name">{m.name}</span>
              </span>
              <span className="hint tile-sub">{artists || trackCountLabel(m.tracks.length)}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}
