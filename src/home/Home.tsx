import { useEffect, useRef, useState, type ReactNode } from "react";
import { searchKind, type Track } from "../library/api";
import { AlbumShelf, useLoad } from "../library/Lists";
import { ContinueCard } from "./ContinueCard";
import { keptContinue, preloadContinue } from "./continue";
import { LiveRadioShelf, preloadLiveRadioShelf } from "../liveRadio/LiveRadio";
import { LibraryItems } from "./LibraryItems";
import { useNav } from "../nav";
import { usePageReturns } from "../ui/PageFrame";
import { Art } from "../player/Art";
import { usePlayback } from "../player/PlayerContext";
import { pickRadioSeeds, useRadio } from "../radio/radio";
import { coerceSeedCooldown, rememberShownSeeds } from "../radio/radioSeedCooldown";
import { HeartIcon, HistoryIcon, PersonIcon, SearchIcon } from "../ui/icons";
import { ShelfHead } from "../ui/ShelfHead";
import { SkeletonShelf } from "../ui/Skeleton";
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
 *  that turns out empty keeps its place with a note of the tiles' height (#9);
 *  one that fails says so on its own shelf.
 *
 *  Nothing moves as Home fills in (#9): it draws once the plugins' kept
 *  answers and the library's totals are in, and each library shelf still
 *  loading holds its place with placeholders of its size; the plugins'
 *  fresh answers change shelves already drawn in place. */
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
  const seeds = useRadioSeeds(picks);
  const tracks = totals.data?.[0].total ?? null;
  // The Continue card sits at the top and Live radio under it: Home draws the
  // shelves once it has their kept answers, so neither pushes the rest down.
  const [keptRead, setKeptRead] = useState(false);
  useEffect(() => {
    void Promise.all([keptContinue() !== undefined || preloadContinue(), preloadLiveRadioShelf()]).then(() => setKeptRead(true));
  }, []);
  // Once drawn, Home stays drawn: a later reload changes the shelves in place.
  const drawn = useRef(false);
  const ready = drawn.current || homeReady(keptRead, totals);
  drawn.current = ready;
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
      {ready && tracks != null && tracks > 0 && (
        <button
          className="hint field-note pad-x library-jump"
          onClick={() => document.getElementById(LIBRARY_ID)?.scrollIntoView({ behavior: "smooth", block: "start" })}
        >
          {tracks.toLocaleString()} tracks · {totals.data![1].total.toLocaleString()} albums · works offline ·{" "}
          <span className="accent">Your library</span>
        </button>
      )}
      {totals.error && <p className="error pad">{totals.error}</p>}
      {!ready && <HomeSkeleton />}
      {ready && tracks === 0 && (
        <>
          <LiveRadioShelf />
          <h2 className="section-title">Your own music</h2>
          <div className="empty-card">
            <p>Have a music server? Add a Subsonic or Jellyfin server to play it here. Your library syncs to this phone, so it opens fast and works offline.</p>
            <button onClick={() => nav.push({ kind: "settings", section: "servers" })}>Add a server</button>
          </div>
        </>
      )}
      {ready && tracks != null && tracks > 0 && (
        <>
          <ContinueCard initial={keptContinue() ?? null} />
          <LiveRadioShelf />
          <RadioShelf seeds={seeds.data} error={seeds.error} />
          <MixShelf title="Made for you" subtitle="Mixes from your listening" mixes={mixes.data ? madeForYou(mixes.data) : null} error={mixes.error} empty={EMPTY_NOTES.madeForYou} />
          <ListsShelf lists={lists.data} error={lists.error} />
          <MixShelf
            title="Discover by decade"
            subtitle="A mix for each decade in your library"
            mixes={mixes.data ? decades(mixes.data) : null}
            error={mixes.error}
            empty={EMPTY_NOTES.decades}
          />
          <MixShelf
            title="Forgotten favorites"
            subtitle="Old favorites you haven’t played in a while"
            mixes={forgotten.data?.map((m, i) => ({ id: i, name: forgottenMixName(m.tag), kind: "forgotten", tracks: m.tracks })) ?? null}
            error={forgotten.error}
            empty={EMPTY_NOTES.forgotten}
          />
          <ShelfHead title="Recently added" subtitle="Albums new to your library" />
          {!newest.data && !newest.error && <SkeletonShelf />}
          {newest.error && <p className="error pad">Couldn't load recently added albums: {newest.error}</p>}
          {albums.length > 0 && <AlbumShelf albums={albums} />}
          {newest.data && albums.length === 0 && <EmptyShelf note={EMPTY_NOTES.recent} />}
          <ShelfHead id={LIBRARY_ID} title="Your library" subtitle="Browse everything, and what you liked, played and downloaded" />
          <LibraryItems />
        </>
      )}
    </section>
  );
}

/** Whether Home can draw: the kept plugin answers are read (the Continue
 *  card and Live radio, at the top) and the totals are in (or failed). A
 *  library shelf still loading draws its own placeholders, so the slowest
 *  query never holds back the rest. Pure — tested. */
export function homeReady(keptRead: boolean, totals: { data: unknown; error: string | null }): boolean {
  return keptRead && (totals.data != null || totals.error != null);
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
  if (!lists) return <ShelfPlaceholder title="Your lists" subtitle={LISTS_SUB} mix />;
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
    return (
      <>
        <ShelfHead title="Your lists" subtitle={LISTS_SUB} />
        {failed || <EmptyShelf note={EMPTY_NOTES.lists} mix />}
      </>
    );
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

const RADIO_TITLE = "Stations from your library";
const RADIO_SUB = "Endless radio spun from songs you’ll like";

/** What a Home shelf says when it turns out empty, in place of its tiles. */
export const EMPTY_NOTES = {
  radio: "Stations start from songs in your library. Once it has synced, they show here.",
  madeForYou: "Mixes come from what you play. Play some music and they show here.",
  lists: "Lists come from your plays and likes. Play or like some songs and they show here.",
  decades: "No decade has enough songs for a mix yet.",
  forgotten: "Nothing forgotten yet: favorites show here once you haven’t played them in a while.",
  recent: "No albums were added recently.",
} as const;

/** A shelf that loaded empty: a note in a box as tall as its tiles, so the
 *  shelves under it stay where they were drawn (#9). */
function EmptyShelf({ note, mix = false }: { note: string; mix?: boolean }) {
  return (
    <div className="shelf shelf-empty">
      {/* An invisible tile gives the box a tile row's exact height. */}
      <span className="tile" aria-hidden="true" style={{ visibility: "hidden" }}>
        <span className="tile-art" />
        {!mix && <span className="tile-title">{"\u00a0"}</span>}
        <span className="hint tile-sub">{"\u00a0"}</span>
      </span>
      <p className="hint shelf-empty-note">{note}</p>
    </div>
  );
}

/** A shelf still loading: its heading and tiles' worth of placeholders, so
 *  it lands in place (#9). */
function ShelfPlaceholder({ title, subtitle, round = false, mix = false }: { title: string; subtitle?: string; round?: boolean; mix?: boolean }) {
  return (
    <>
      <ShelfHead title={title} subtitle={subtitle} />
      <SkeletonShelf round={round} mix={mix} />
    </>
  );
}

/** Home before its shelves are in: the totals line and two shelves' worth of
 *  placeholders, so the first shelves land where the placeholders were. */
function HomeSkeleton() {
  return (
    <>
      <div className="library-jump-skel" aria-hidden="true">
        <span className="skel skel-line" />
      </div>
      {[0, 1].map((i) => (
        <div key={i} aria-hidden="true">
          {/* A heading and subtitle of real text under a bar, so they are exactly as tall as the shelf heads coming. */}
          <div className="section-head">
            <h2 className="section-title" style={{ flex: 1 }}>
              <span className="skel skel-bar" style={{ width: "40%" }}>{"\u00a0"}</span>
            </h2>
          </div>
          <p className="hint shelf-sub">
            <span className="skel skel-bar" style={{ width: "60%" }}>{"\u00a0"}</span>
          </p>
          <SkeletonShelf />
        </div>
      ))}
    </>
  );
}

/** Seeds for Stations from your library (`pick_radio_seeds`), picked again
 *  when `picks` changes; a seed shown on the last refreshes is cooled down so
 *  the row changes (desktop rule). What's shown stays until the new pick. */
function useRadioSeeds(picks: number): { data: Track[] | null; error: string | null } {
  const [seeds, setSeeds] = useState<Track[] | null>(null);
  const [error, setError] = useState<string | null>(null);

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
  return { data: seeds, error };
}

/** Stations from songs you'll like, from `useRadioSeeds`. */
function RadioShelf({ seeds, error }: { seeds: Track[] | null; error: string | null }) {
  const startRadio = useRadio();
  const [starting, setStarting] = useState<number | null>(null);
  if (!error && !seeds) return <ShelfPlaceholder title={RADIO_TITLE} subtitle={RADIO_SUB} round />;
  if (!error && seeds!.length === 0) {
    return (
      <>
        <ShelfHead title={RADIO_TITLE} subtitle={RADIO_SUB} />
        <EmptyShelf note={EMPTY_NOTES.radio} />
      </>
    );
  }
  return (
    <>
      <ShelfHead title={RADIO_TITLE} subtitle={RADIO_SUB} />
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
            <TrackTileArt track={t} className="tile-art round" />
            <span className="tile-title">{starting === t.id ? "Starting…" : t.title}</span>
            <span className="hint tile-sub">{t.artist_name ?? ""}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** A tile's picture for a song: its own cover, else its album's, which the
 *  plugins can find when the server has none (a track's picture can't). */
function TrackTileArt({ track, className }: { track: Track; className: string }) {
  return <Art trackId={track.id} albumFallback={track.album_id} px={512} className={className} />;
}

/** Mix cards: a tap plays the mix from the top. */
function MixShelf({
  title,
  subtitle,
  mixes,
  error,
  empty,
}: {
  title: string;
  subtitle?: string;
  mixes: HomeMix[] | null;
  error: string | null;
  /** The note when there is no mix to show. */
  empty: string;
}) {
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
  if (!mixes) return <ShelfPlaceholder title={title} subtitle={subtitle} mix />;
  if (shown.length === 0) {
    return (
      <>
        <ShelfHead title={title} subtitle={subtitle} />
        <EmptyShelf note={empty} mix />
      </>
    );
  }
  return (
    <>
      <ShelfHead title={title} subtitle={subtitle} />
      <div className="shelf">
        {shown.map((m) => {
          const artists = [...new Set(m.tracks.map((t) => t.artist_name).filter(Boolean))].slice(0, 3).join(", ");
          return (
            <button key={`${m.kind}:${m.id}`} className="tile" onClick={() => void playback.play(m.tracks.map((t) => t.id), 0)}>
              <span className="mix-art">
                <TrackTileArt track={m.tracks[0]} className="tile-art" />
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
