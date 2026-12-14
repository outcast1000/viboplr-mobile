import { useEffect, useState, type ReactNode } from "react";
import { searchKind, type Album, type Track } from "../library/api";
import { AlbumShelf, useLoad } from "../library/Lists";
import { ContinueCard } from "./ContinueCard";
import { useMenus } from "../library/menus";
import { useNav } from "../nav";
import { Art } from "../player/Art";
import { usePlayback } from "../player/PlayerContext";
import { pickRadioSeeds, useRadio } from "../radio/radio";
import { coerceSeedCooldown, rememberShownSeeds } from "../radio/radioSeedCooldown";
import { HeartIcon, HistoryIcon, PersonIcon, SearchIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import {
  decades,
  FORGOTTEN_MIX_COUNT,
  forgottenMixes,
  forgottenMixName,
  homeMixes,
  madeForYou,
  MIX_SIZE,
  RADIO_STATION_COUNT,
  trackCountLabel,
  YOUR_LISTS_SIZE,
  yourLists,
  type HomeMix,
} from "./api";

const COOLDOWN_KEY = "vibo.home.radioSeedCooldown";

/** Home: what another device left to continue, one-tap shortcuts, then the
 *  desktop's shelves in the desktop's order (Radio, Made for you, Discover by
 *  decade, Forgotten favorites).
 *  A shelf with nothing to show is left out; one that fails says so. */
export function Home() {
  const nav = useNav();
  const newest = useLoad(() => searchKind({ entity: "albums", sort: "added", sortDir: "desc", limit: 14 }), "newest albums", []);
  const lists = useLoad(() => yourLists(YOUR_LISTS_SIZE), "your lists", []);
  const mixes = useLoad(homeMixes, "home mixes", []);
  const forgotten = useLoad(() => forgottenMixes(FORGOTTEN_MIX_COUNT, MIX_SIZE), "forgotten favorites", []);
  const albums = newest.data?.albums ?? [];
  const emptyLibrary = newest.data != null && albums.length === 0;

  return (
    <section>
      <div className="page-head">
        <h1>Home</h1>
        <button className="avatar" aria-label="Settings and servers" onClick={() => nav.push({ kind: "settings" })}>
          <PersonIcon />
        </button>
      </div>
      {newest.error && <p className="error pad">{newest.error}</p>}
      {!newest.data && !newest.error && <p className="hint pad">Loading…</p>}
      {emptyLibrary && (
        <div className="empty-card">
          <p>Add a Subsonic or Jellyfin server to start listening. Your library syncs to this phone, so it opens fast and works offline.</p>
          <button onClick={() => nav.push({ kind: "settings" })}>Add a server</button>
        </div>
      )}
      {!emptyLibrary && newest.data && (
        <>
          <ContinueCard />
          <QuickGrid lists={lists.data} albums={albums.slice(0, 6)} />
          <RadioShelf />
          <MixShelf title="Made for you" subtitle="Mixes from your listening" mixes={mixes.data ? madeForYou(mixes.data) : null} error={mixes.error} />
          <MixShelf title="Discover by decade" mixes={mixes.data ? decades(mixes.data) : null} error={mixes.error} />
          <MixShelf
            title="Forgotten favorites"
            subtitle="Old favorites you haven’t played in a while"
            mixes={forgotten.data?.map((m, i) => ({ id: i, name: forgottenMixName(m.tag), kind: "forgotten", tracks: m.tracks })) ?? null}
            error={forgotten.error}
          />
          {albums.length > 6 && (
            <>
              <h2 className="section-title">Recently added</h2>
              <AlbumShelf albums={albums.slice(6)} />
            </>
          )}
        </>
      )}
    </section>
  );
}

interface Tile {
  key: string;
  title: string;
  art: ReactNode;
  open: () => void;
  menu?: () => void;
}

/** Two columns of compact tiles: the desktop's "Your lists" (each plays its
 *  list) and the newest albums, the things most likely tapped next. */
function QuickGrid({ lists, albums }: { lists: import("./api").YourLists | null; albums: Album[] }) {
  const nav = useNav();
  const playback = usePlayback();
  const menus = useMenus();
  const play = (tracks: Track[]) => void playback.play(tracks.map((t) => t.id), 0);
  const listTile = (key: string, title: string, tracks: Track[] | undefined, art: ReactNode, color: string): Tile[] =>
    tracks && tracks.length > 0
      ? [{ key, title, open: () => play(tracks), art: <span className="quick-art icon-art" style={{ background: color }}>{art}</span> }]
      : [];
  const tiles: Tile[] = [
    ...listTile("latest", "Latest additions", lists?.latest_additions, <SearchIcon />, "#2e5c4a"),
    ...listTile("most", "Most played", lists?.most_played, <HistoryIcon />, "#5c4a2e"),
    ...listTile("liked", "Liked songs", lists?.liked, <HeartIcon filled />, "#5a3a1a"),
    ...listTile("never", "Never played", lists?.never_played, <PersonIcon />, "#3f3f5e"),
    ...albums.map((a) => ({
      key: `album:${a.id}`,
      title: a.title,
      art: <Art trackId={a.id} subject="album" px={128} className="quick-art" />,
      open: () => nav.push({ kind: "album", album: a }),
      menu: () => void menus.album(a),
    })),
  ].slice(0, 6);
  if (tiles.length === 0) return null;
  return (
    <div className="quick">
      {tiles.map((t) => (
        <button key={t.key} className="quick-tile" onClick={t.open} {...(t.menu ? longPress(t.menu) : {})}>
          {t.art}
          <span className="quick-title">{t.title}</span>
        </button>
      ))}
    </div>
  );
}

/** Stations from songs you'll like (`pick_radio_seeds`); a seed shown on the
 *  last refreshes is cooled down so the row changes (desktop rule). */
function RadioShelf() {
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
  }, []);

  if (!error && (!seeds || seeds.length === 0)) return null;
  return (
    <>
      <div className="section-head">
        <h2 className="section-title">Radio</h2>
      </div>
      <p className="hint shelf-sub">Stations spun from songs you’ll like</p>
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
        <h2 className="section-title">{title}</h2>
        <p className="error pad">Couldn't load {title}: {error}</p>
      </>
    );
  }
  const shown = (mixes ?? []).filter((m) => m.tracks.length > 0);
  if (shown.length === 0) return null;
  return (
    <>
      <h2 className="section-title">{title}</h2>
      {subtitle && <p className="hint shelf-sub">{subtitle}</p>}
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
