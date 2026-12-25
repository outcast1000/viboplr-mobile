import { useEffect, useState } from "react";
import { useNav } from "../nav";
import { Art } from "../player/Art";
import { usePlayback } from "../player/PlayerContext";
import { DownloadIcon, MoreIcon, PlayIcon } from "../ui/icons";
import {
  addDownloads,
  albumDownloadState,
  unfinishedIds,
  progressPercent,
  removeDownloads,
  useDownloadProgress,
  useDownloadStates,
} from "../downloads/api";
import { longPress } from "../ui/menu";
import { SkeletonRows } from "../ui/Skeleton";
import { useMenus, type MenuTrack } from "./menus";
import { InfoTabs, TitleLine } from "../info/InfoTabs";
import type { InfoEntity } from "../types/informationTypes";
import {
  albumTracks,
  browseAlbums,
  formatDuration,
  searchKind,
  tagTracks,
  type Album,
  type Artist,
  type Entity,
  type KindPage,
  type MediaType,
  type Tag,
  type Track,
} from "./api";

const PAGE = 500;

/** Every page of a paged list, one request after another until a short page. */
async function allPages<T>(page: (offset: number, limit: number) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const rows = await page(out.length, PAGE);
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** Loads once per `deps`; shows loading, failure and empty states (feedback rule).
 *  With `keep`, what is shown stays until the new answer replaces it. */
export function useLoad<T>(load: () => Promise<T>, what: string, deps: unknown[], keep = false): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!keep) {
      setData(null);
      setError(null);
    }
    load()
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e) => {
        console.error(`loading ${what} failed`, e);
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, deps);
  return { data, error };
}

/** A list's error, empty or loading state. Loading draws placeholder rows
 *  like the ones coming (`rows`: with square or round art, or numbered
 *  without), so the list takes their place instead of growing (#9). */
export function Status({
  error,
  loading,
  empty,
  rows = "square",
}: {
  error: string | null;
  loading: boolean;
  empty: string | false;
  rows?: "square" | "round" | "none";
}) {
  if (error) return <p className="error pad">{error}</p>;
  if (loading) return <SkeletonRows art={rows} />;
  if (empty) return <p className="hint pad">{empty}</p>;
  return null;
}

/** Plays a list from one of its tracks; `starting` marks the one on its way. */
export function usePlayTracks() {
  const playback = usePlayback();
  const [starting, setStarting] = useState<number | null>(null);
  async function play(tracks: Track[], index: number) {
    setStarting(tracks[index]?.id ?? null);
    try {
      await playback.play(
        tracks.map((t) => t.id),
        index,
      );
    } finally {
      setStarting(null);
    }
  }
  return { play, starting };
}

/** Tracks, each tap playing the list from there. `numbered` shows track
 *  numbers (an album) instead of covers. */
export function menuTrack(t: Track): MenuTrack {
  return {
    trackId: t.id,
    title: t.title,
    artist: t.artist_name,
    album: t.album_title,
    durationSecs: t.duration_secs,
    albumId: t.album_id,
    artistId: t.artist_id,
  };
}

/** Tracks, each tap playing the list from there — or, with `onPlay`, doing
 *  what the caller says (search starts a radio station from the track). */
export function TrackRows({
  tracks,
  numbered = false,
  onPlay,
}: {
  tracks: Track[];
  numbered?: boolean;
  onPlay?: (t: Track) => Promise<unknown>;
}) {
  const { play: playList, starting: listStarting } = usePlayTracks();
  const [ownStarting, setOwnStarting] = useState<number | null>(null);
  const starting = onPlay ? ownStarting : listStarting;
  const play = async (list: Track[], i: number) => {
    if (!onPlay) return playList(list, i);
    setOwnStarting(list[i].id);
    try {
      await onPlay(list[i]);
    } finally {
      setOwnStarting(null);
    }
  };
  const current = usePlayback().current?.trackId;
  const menus = useMenus();
  const downloads = useDownloadStates(tracks.map((t) => t.id));
  return (
    <ul className="list">
      {tracks.map((t, i) => (
        <li key={t.id} className="item-with-action">
          <button
            className={t.id === current ? "item current" : "item"}
            onClick={() => void play(tracks, i)}
            {...longPress((el) => void menus.track(menuTrack(t), el))}
          >
            {numbered ? (
              <span className="num">{t.track_number ?? ""}</span>
            ) : (
              <Art trackId={t.id} px={128} className="item-art" />
            )}
            <span className="item-text">
              <span className="item-title">{t.title}</span>
              <span className="hint">
                {downloads.get(t.id)?.state === "done" && (
                  <span className="offline-mark" aria-label="Downloaded">
                    <DownloadIcon size={14} />
                  </span>
                )}
                {starting === t.id
                  ? "Starting…"
                  : downloads.get(t.id)?.state === "downloading"
                    ? <Downloading trackId={t.id} />
                    : [numbered ? null : t.artist_name, numbered ? null : t.album_title, formatDuration(t.duration_secs)]
                        .filter(Boolean)
                        .join(" · ")}
              </span>
            </span>
          </button>
          <button className="icon ghost" aria-label={`More for ${t.title}`} onClick={(e) => void menus.track(menuTrack(t), e.currentTarget)}>
            <MoreIcon size={20} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** "Downloading 42%" for the row whose file is on its way; only that row
 *  follows the progress events (four a second). */
function Downloading({ trackId }: { trackId: number }) {
  const progress = useDownloadProgress();
  const percent = progress?.trackId === trackId ? progressPercent(progress) : null;
  return <>{`Downloading${percent != null ? ` ${percent}%` : "…"}`}</>;
}

export function AlbumRows({ albums }: { albums: Album[] }) {
  const nav = useNav();
  const menus = useMenus();
  return (
    <ul className="list">
      {albums.map((a) => (
        <li key={a.id}>
          <button className="item" onClick={() => nav.push({ kind: "album", album: a })} {...longPress((el) => void menus.album(a, el))}>
            <Art trackId={a.id} subject="album" px={128} className="item-art" />
            <span className="item-text">
              <span className="item-title">{a.title}</span>
              <span className="hint">{[a.artist_name, a.year].filter(Boolean).join(" · ")}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function artistDetail(a: Artist): string {
  return a.track_count > 0 ? `${a.track_count} tracks` : `${a.album_count} albums`;
}

export function ArtistRows({ artists }: { artists: Artist[] }) {
  const nav = useNav();
  const menus = useMenus();
  return (
    <ul className="list">
      {artists.map((a) => (
        <li key={a.id}>
          <button className="item" onClick={() => nav.push({ kind: "artist", artist: a })} {...longPress((el) => void menus.artist(a, el))}>
            <Art trackId={a.id} subject="artist" px={128} className="item-art round" />
            <span className="item-text">
              <span className="item-title">{a.name}</span>
              <span className="hint">{artistDetail(a)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function TagRows({ tags }: { tags: Tag[] }) {
  const nav = useNav();
  return (
    <ul className="list">
      {tags.map((t) => (
        <li key={t.id}>
          <button className="item" onClick={() => nav.push({ kind: "tag", tag: t })}>
            <span className="item-text">
              <span className="item-title">{t.name}</span>
              <span className="hint">{t.track_count} tracks</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Albums side by side, scrolled sideways (a Home shelf). */
export function AlbumShelf({ albums }: { albums: Album[] }) {
  const nav = useNav();
  const menus = useMenus();
  return (
    <div className="shelf">
      {albums.map((a) => (
        <button key={a.id} className="tile" onClick={() => nav.push({ kind: "album", album: a })} {...longPress((el) => void menus.album(a, el))}>
          <Art trackId={a.id} subject="album" px={512} className="tile-art" />
          <span className="tile-title">{a.title}</span>
          <span className="hint tile-sub">{a.artist_name ?? ""}</span>
        </button>
      ))}
    </div>
  );
}

/** One kind of entity, a page at a time with "Show more": a browse list
 *  (empty query) or a search's "See all". */
export function KindList({
  entity,
  query = "",
  mediaType,
  sort,
  sortDir,
  onPlayTrack,
}: {
  entity: Entity;
  query?: string;
  mediaType?: MediaType;
  sort?: string;
  sortDir?: "asc" | "desc";
  onPlayTrack?: (t: Track) => Promise<unknown>;
}) {
  const [pages, setPages] = useState<KindPage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const LIMIT = 100;

  async function load(offset: number, reset: boolean, live: () => boolean) {
    setBusy(true);
    setError(null);
    try {
      const page = await searchKind({ query, entity, mediaType, sort, sortDir, offset, limit: LIMIT });
      if (live()) setPages((p) => (reset ? [page] : [...p, page]));
    } catch (e) {
      console.error(`listing ${entity} (query "${query}") failed`, e);
      if (live()) setError(String(e));
    } finally {
      if (live()) setBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    setPages([]);
    void load(0, true, () => alive);
    return () => {
      alive = false;
    };
  }, [entity, query, mediaType, sort, sortDir]);

  const tracks = pages.flatMap((p) => p.tracks ?? []);
  const albums = pages.flatMap((p) => p.albums ?? []);
  const artists = pages.flatMap((p) => p.artists ?? []);
  const tags = pages.flatMap((p) => p.tags ?? []);
  const shown = tracks.length + albums.length + artists.length + tags.length;
  const total = pages[0]?.total ?? 0;
  const what = mediaType === "video" ? "videos" : entity === "tags" ? "genres" : entity;

  return (
    <>
      <Status
        error={error}
        loading={busy && pages.length === 0}
        rows={entity === "artists" ? "round" : entity === "tags" ? "none" : "square"}
        empty={pages.length > 0 && total === 0 && (query ? `No ${what} match “${query}”.` : `No ${what} yet.`)}
      />
      {entity === "tracks" && <TrackRows tracks={tracks} onPlay={onPlayTrack} />}
      {entity === "albums" && <AlbumRows albums={albums} />}
      {entity === "artists" && <ArtistRows artists={artists} />}
      {entity === "tags" && <TagRows tags={tags} />}
      {shown > 0 && shown < total && (
        <div className="more">
          <button className="secondary" disabled={busy} onClick={() => void load(shown, false, () => true)}>
            {busy ? "Loading…" : `Show more (${total - shown} left)`}
          </button>
        </div>
      )}
    </>
  );
}

/** An album as information types name it (the entity key is name-based). */
function albumEntity(album: Album): InfoEntity {
  const e: InfoEntity = { kind: "album", name: album.title, id: album.id };
  if (album.artist_name) e.artistName = album.artist_name;
  return e;
}

function artistEntity(artist: Artist): InfoEntity {
  return { kind: "artist", name: artist.name, id: artist.id };
}

export function AlbumView({ album }: { album: Album }) {
  const { data, error } = useLoad(() => albumTracks(album.id), "album tracks", [album.id]);
  const playback = usePlayback();
  const { play } = usePlayTracks();
  const ids = data?.map((t) => t.id) ?? [];
  const downloadStates = useDownloadStates(ids);
  const offline = albumDownloadState(ids, downloadStates);

  async function toggleDownload() {
    try {
      if (offline === "done") {
        await removeDownloads(ids);
        playback.showNotice({ kind: "info", text: "Download removed" });
      } else if (offline === "active") {
        // Only what hasn't finished: the songs already downloaded stay.
        await removeDownloads(unfinishedIds(ids, downloadStates));
        playback.showNotice({ kind: "info", text: "Download cancelled" });
      } else {
        const n = await addDownloads(ids);
        playback.showNotice({ kind: "info", text: `Downloading ${n} ${n === 1 ? "song" : "songs"}` });
      }
    } catch (e) {
      console.error(`changing the download of "${album.title}" failed`, e);
      playback.showNotice({ kind: "error", text: `Changing the download failed: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  return (
    <section>
      <div className="hero">
        <Art trackId={album.id} subject="album" px={512} className="hero-art" />
        <h1 className="hero-title">{album.title}</h1>
        <p className="hint">{[album.artist_name, album.year, `${album.track_count} tracks`].filter(Boolean).join(" · ")}</p>
        <div className="hero-title-line">
          <TitleLine entity={albumEntity(album)} />
        </div>
        {/* Drawn at once, waiting for the tracks, so the list doesn't drop when they come. */}
        {(!data || data.length > 0) && (
          <div className="hero-actions">
            <button className="secondary" disabled={!data} onClick={() => data && void playback.addToQueue(data.map((t) => t.id))}>
              Add to queue
            </button>
            <button className="secondary" disabled={!data} onClick={() => data && void playback.playNext(data.map((t) => t.id))}>
              Play next
            </button>
            <button
              className={offline === "done" ? "icon secondary on" : "icon secondary"}
              aria-label={offline === "done" ? "Remove download" : offline === "active" ? "Cancel download" : "Download album"}
              aria-pressed={offline === "done"}
              disabled={!data}
              onClick={() => void toggleDownload()}
            >
              <DownloadIcon size={20} />
            </button>
            <button className="play-round" aria-label="Play album" disabled={!data} onClick={() => data && void play(data, 0)}>
              <PlayIcon size={22} />
            </button>
          </div>
        )}
      </div>
      <Status error={error} loading={!data && !error} rows="none" empty={data?.length === 0 && "This album has no tracks."} />
      {data && <TrackRows tracks={data} numbered />}
      <InfoTabs entity={albumEntity(album)} />
    </section>
  );
}

export function ArtistView({ artist }: { artist: Artist }) {
  const { data, error } = useLoad(() => allPages((o, l) => browseAlbums(artist.id, o, l)), "artist albums", [artist.id]);
  const menus = useMenus();
  return (
    <section>
      <div className="hero">
        <Art trackId={artist.id} subject="artist" px={512} className="hero-art round" />
        <h1 className="hero-title">{artist.name}</h1>
        <p className="hint">{artistDetail(artist)}</p>
        <div className="hero-title-line">
          <TitleLine entity={artistEntity(artist)} />
        </div>
        <div className="hero-actions">
          <button className="icon secondary" aria-label={`More for ${artist.name}`} onClick={(e) => void menus.artist(artist, e.currentTarget)}>
            <MoreIcon size={20} />
          </button>
        </div>
      </div>
      <h2 className="section-title">Albums</h2>
      <Status error={error} loading={!data && !error} empty={data?.length === 0 && "No albums by this artist."} />
      {data && <AlbumRows albums={data} />}
      <InfoTabs entity={artistEntity(artist)} />
    </section>
  );
}

export function TagView({ tag }: { tag: Tag }) {
  const { data, error } = useLoad(() => tagTracks(tag.id), "genre tracks", [tag.id]);
  const { play } = usePlayTracks();
  return (
    <section>
      <div className="page-head">
        <h1>{tag.name}</h1>
        {/* Held in place (disabled) until the tracks are in, so the heading doesn't grow. */}
        {(!data || data.length > 0) && (
          <button className="play-round" aria-label={`Play ${tag.name}`} disabled={!data} onClick={() => data && void play(data, 0)}>
            <PlayIcon size={22} />
          </button>
        )}
      </div>
      <p className="hint pad">{tag.track_count} tracks</p>
      <Status error={error} loading={!data && !error} empty={data?.length === 0 && "No tracks in this genre."} />
      {data && <TrackRows tracks={data} />}
    </section>
  );
}
