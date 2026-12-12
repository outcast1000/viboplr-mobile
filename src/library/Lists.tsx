import { useEffect, useState } from "react";
import { usePlayback } from "../player/PlayerContext";
import { albumTracks, browseAlbums, browseArtists, formatDuration, type Album, type Artist, type Track } from "./api";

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

/** Loads once; shows loading, failure and empty states (feedback rule). */
function useLoad<T>(load: () => Promise<T>, what: string, deps: unknown[]): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    load()
      .then((d) => live && setData(d))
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

function Status({ error, loading, empty }: { error: string | null; loading: boolean; empty: string | false }) {
  if (error) return <p className="error">{error}</p>;
  if (loading) return <p className="hint">Loading…</p>;
  if (empty) return <p className="hint">{empty}</p>;
  return null;
}

export function AlbumList({ artistId, onOpen }: { artistId: number | null; onOpen: (a: Album) => void }) {
  const { data, error } = useLoad(() => allPages((o, l) => browseAlbums(artistId, o, l)), "albums", [artistId]);
  return (
    <>
      <Status error={error} loading={!data && !error} empty={data?.length === 0 && "No albums yet. Add a server to sync one."} />
      <ul className="rows">
        {data?.map((a) => (
          <li key={a.id}>
            <button className="row" onClick={() => onOpen(a)}>
              <span className="row-title">{a.title}</span>
              <span className="hint">
                {[a.artist_name, a.year, `${a.track_count} tracks`].filter(Boolean).join(" · ")}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

export function ArtistList({ onOpen }: { onOpen: (a: Artist) => void }) {
  const { data, error } = useLoad(() => allPages(browseArtists), "artists", []);
  return (
    <>
      <Status error={error} loading={!data && !error} empty={data?.length === 0 && "No artists yet. Add a server to sync one."} />
      <ul className="rows">
        {data?.map((a) => (
          <li key={a.id}>
            <button className="row" onClick={() => onOpen(a)}>
              <span className="row-title">{a.name}</span>
              <span className="hint">
                {a.track_count > 0 ? `${a.track_count} tracks` : `${a.album_count} albums`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

export function AlbumView({ album }: { album: Album }) {
  const { data, error } = useLoad(() => albumTracks(album.id), "album tracks", [album.id]);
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

  return (
    <section>
      <h2>{album.title}</h2>
      <p className="hint">{[album.artist_name, album.year].filter(Boolean).join(" · ")}</p>
      {data && data.length > 0 && (
        <div className="actions">
          <button className="secondary" onClick={() => void playback.addToQueue(data.map((t) => t.id))}>
            Add to queue
          </button>
          <button className="secondary" onClick={() => void playback.playNext(data.map((t) => t.id))}>
            Play next
          </button>
          <button onClick={() => void play(data, 0)}>Play</button>
        </div>
      )}
      <Status error={error} loading={!data && !error} empty={data?.length === 0 && "This album has no tracks."} />
      <ul className="rows">
        {data?.map((t, i) => (
          <li key={t.id}>
            <button className="row track" onClick={() => void play(data, i)}>
              <span className="num">{t.track_number ?? ""}</span>
              <span className="row-title">{t.title}</span>
              <span className="hint">{starting === t.id ? "Starting…" : formatDuration(t.duration_secs)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ArtistView({ artist, onOpenAlbum }: { artist: Artist; onOpenAlbum: (a: Album) => void }) {
  return (
    <section>
      <h2>{artist.name}</h2>
      <AlbumList artistId={artist.id} onOpen={onOpenAlbum} />
    </section>
  );
}
