import { useEffect, useRef, useState } from "react";
import { albumTracks, searchKind, searchLibrary, type Album, type Artist, type Entity, type MediaType, type SearchResults } from "../library/api";
import { AlbumShelf, ArtistRows, artistDetail, KindList, TrackRows, usePlayTracks } from "../library/Lists";
import { useNav } from "../nav";
import { Art } from "../player/Art";
import { BackIcon, CloseIcon, PlayIcon, SearchIcon } from "../ui/icons";
import { StationResults } from "../liveRadio/LiveRadio";
import { useRadio } from "../radio/radio";
import { addRecent, loadRecents, removeRecent, saveRecents, type Recent } from "./recents";

type Kind = "all" | "tracks" | "albums" | "artists" | "videos";
const KINDS: { kind: Exclude<Kind, "all">; label: string; entity: Entity; mediaType?: MediaType }[] = [
  { kind: "tracks", label: "Tracks", entity: "tracks", mediaType: "audio" },
  { kind: "albums", label: "Albums", entity: "albums" },
  { kind: "artists", label: "Artists", entity: "artists" },
  { kind: "videos", label: "Videos", entity: "tracks", mediaType: "video" },
];
const DEBOUNCE_MS = 150;

/** Search over the phone's copy of every server: results as you type,
 *  grouped by kind, with recent searches before the first letter. */
export function SearchPage({ initialQuery = "" }: { initialQuery?: string }) {
  const nav = useNav();
  const startRadio = useRadio();
  const [text, setText] = useState(initialQuery);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [counts, setCounts] = useState<Partial<Record<Kind, number>>>({});
  const [error, setError] = useState<string | null>(null);
  const [recents, setRecents] = useState<Recent[]>(loadRecents);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  // Opened with a query (an artist from History): show its results, keyboard down.
  useEffect(() => {
    if (!initialQuery) input.current?.focus();
  }, []);

  // Wait for a pause in typing, then search; an older answer never replaces a newer one.
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  useEffect(() => {
    const mine = ++seq.current;
    setError(null);
    if (!query) {
      setResults(null);
      setCounts({});
      return;
    }
    searchLibrary(query)
      .then((r) => mine === seq.current && setResults(r))
      .catch((e) => {
        console.error(`searching "${query}" failed`, e);
        if (mine === seq.current) setError(String(e));
      });
    Promise.all(KINDS.map((k) => searchKind({ query, entity: k.entity, mediaType: k.mediaType, limit: 1 })))
      .then((pages) => {
        if (mine !== seq.current) return;
        setCounts(Object.fromEntries(KINDS.map((k, i) => [k.kind, pages[i].total])));
      })
      .catch((e) => console.error(`counting results for "${query}" failed`, e));
  }, [query]);

  const remember = (r: Recent) => {
    const next = addRecent(recents, r);
    setRecents(next);
    saveRecents(next);
  };
  const forget = (r: Recent | null) => {
    const next = r ? removeRecent(recents, r) : [];
    setRecents(next);
    saveRecents(next);
  };
  const openAlbum = (album: Album) => {
    remember({ kind: "album", id: album.id, title: album.title, subtitle: album.artist_name });
    nav.push({ kind: "album", album });
  };
  const openArtist = (artist: Artist) => {
    remember({ kind: "artist", id: artist.id, title: artist.name, subtitle: null });
    nav.push({ kind: "artist", artist });
  };

  const active = KINDS.find((k) => k.kind === kind);

  return (
    <section className="search">
      <div className="search-head">
        <button className="icon ghost" aria-label="Back" onClick={nav.back}>
          <BackIcon />
        </button>
        <label className="field focused">
          <SearchIcon size={20} />
          <span className="sr-only">Search music and radio</span>
          <input
            ref={input}
            value={text}
            placeholder="Search music and radio"
            enterKeyHint="search"
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                remember({ kind: "query", text: text.trim() });
                input.current?.blur();
              }
            }}
          />
          {text && (
            <button className="icon ghost small" aria-label="Clear" onClick={() => (setText(""), input.current?.focus())}>
              <CloseIcon size={18} />
            </button>
          )}
        </label>
      </div>

      {!query && (
        <RecentList
          recents={recents}
          onPick={(r) => {
            if (r.kind === "query") setText(r.text);
            else if (r.kind === "album")
              nav.push({ kind: "album", album: { id: r.id, title: r.title, artist_name: r.subtitle, artist_id: null, year: null, track_count: 0, liked: 0 } });
            else nav.push({ kind: "artist", artist: { id: r.id, name: r.title, track_count: 0, album_count: 0, liked: 0 } });
          }}
          onRemove={forget}
        />
      )}

      {query && (
        <div className="chips" role="group" aria-label="Show">
          <button className={kind === "all" ? "chip on" : "chip"} onClick={() => setKind("all")}>
            All
          </button>
          {KINDS.map((k) => (
            <button key={k.kind} className={kind === k.kind ? "chip on" : "chip"} onClick={() => setKind(k.kind)}>
              {k.label}
              {counts[k.kind] != null && <span className="chip-count">{counts[k.kind]}</span>}
            </button>
          ))}
        </div>
      )}

      {query && error && <p className="error pad">{error}</p>}
      {query && kind === "all" && results && (
        <AllResults
          query={query}
          results={results}
          counts={counts}
          onSeeAll={setKind}
          onOpenAlbum={openAlbum}
          onOpenArtist={openArtist}
          onPlayed={() => remember({ kind: "query", text: query })}
        />
      )}
      {query && kind === "all" && <StationResults query={query} />}
      {query && active && (
        <div onClickCapture={() => remember({ kind: "query", text: query })}>
          <KindList
            entity={active.entity}
            mediaType={active.mediaType}
            query={query}
            onPlayTrack={(t) => startRadio({ title: t.title, artist: t.artist_name })}
          />
        </div>
      )}
    </section>
  );
}

function RecentList({ recents, onPick, onRemove }: { recents: Recent[]; onPick: (r: Recent) => void; onRemove: (r: Recent | null) => void }) {
  if (recents.length === 0) return <p className="hint pad">Search artists, albums, tracks and videos on your servers (it works offline), and live radio stations.</p>;
  return (
    <>
      <div className="section-head">
        <h2 className="section-title">Recent searches</h2>
        <button className="link" onClick={() => onRemove(null)}>
          Clear
        </button>
      </div>
      <ul className="list">
        {recents.map((r) => (
          <li key={r.kind === "query" ? `q:${r.text}` : `${r.kind}:${r.id}`} className="item-with-action">
            <button className="item" onClick={() => onPick(r)}>
              {r.kind === "query" ? (
                <span className="item-art icon-art">
                  <SearchIcon size={20} />
                </span>
              ) : (
                <Art trackId={r.id} subject={r.kind} px={128} className={r.kind === "artist" ? "item-art round" : "item-art"} />
              )}
              <span className="item-text">
                <span className="item-title">{r.kind === "query" ? `“${r.text}”` : r.title}</span>
                <span className="hint">
                  {r.kind === "query" ? "Search" : r.kind === "artist" ? "Artist" : ["Album", r.subtitle].filter(Boolean).join(" · ")}
                </span>
              </span>
            </button>
            <button className="icon ghost" aria-label="Remove from recent searches" onClick={() => onRemove(r)}>
              <CloseIcon size={18} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function AllResults({
  query,
  results,
  counts,
  onSeeAll,
  onOpenAlbum,
  onOpenArtist,
  onPlayed,
}: {
  query: string;
  results: SearchResults;
  counts: Partial<Record<Kind, number>>;
  onSeeAll: (k: Kind) => void;
  onOpenAlbum: (a: Album) => void;
  onOpenArtist: (a: Artist) => void;
  onPlayed: () => void;
}) {
  const { artists, albums, tracks, top } = results;
  const startRadio = useRadio();
  if (artists.length + albums.length + tracks.length === 0) {
    return <p className="hint pad">Nothing on your servers matches “{query}”.</p>;
  }
  const tracksShown = tracks.slice(0, 5);
  return (
    <>
      {top && <TopCard top={top} results={results} onOpenAlbum={onOpenAlbum} onOpenArtist={onOpenArtist} onPlayed={onPlayed} />}
      {tracksShown.length > 0 && (
        <>
          <SectionHead title="Tracks" more={tracks.length > 5 ? () => onSeeAll("tracks") : undefined} count={counts.tracks} />
          <div onClickCapture={onPlayed}>
            <TrackRows tracks={tracksShown} onPlay={(t) => startRadio({ title: t.title, artist: t.artist_name })} />
          </div>
        </>
      )}
      {albums.length > 0 && (
        <>
          <SectionHead title="Albums" more={() => onSeeAll("albums")} count={counts.albums} />
          <div onClickCapture={onPlayed}>
            <AlbumShelf albums={albums} />
          </div>
        </>
      )}
      {artists.length > 0 && (
        <>
          <SectionHead title="Artists" more={artists.length > 3 ? () => onSeeAll("artists") : undefined} count={counts.artists} />
          <div onClickCapture={onPlayed}>
            <ArtistRows artists={artists.slice(0, 3)} />
          </div>
        </>
      )}
    </>
  );
}

function SectionHead({ title, more, count }: { title: string; more?: () => void; count?: number }) {
  return (
    <div className="section-head">
      <h2 className="section-title">{title}</h2>
      {more && (
        <button className="link" onClick={more}>
          {count != null ? `See all ${count}` : "See all"}
        </button>
      )}
    </div>
  );
}

function TopCard({
  top,
  results,
  onOpenAlbum,
  onOpenArtist,
  onPlayed,
}: {
  top: NonNullable<SearchResults["top"]>;
  results: SearchResults;
  onOpenAlbum: (a: Album) => void;
  onOpenArtist: (a: Artist) => void;
  onPlayed: () => void;
}) {
  const { play } = usePlayTracks();
  const startRadio = useRadio();
  const [busy, setBusy] = useState(false);
  let label: string, title: string, sub: string, open: () => void, playIt: (() => Promise<void>) | null;
  if (top.kind === "artist") {
    const a = results.artists.find((x) => x.id === top.id);
    if (!a) return null;
    [label, title, sub, open, playIt] = ["Artist", a.name, artistDetail(a), () => onOpenArtist(a), null];
  } else if (top.kind === "album") {
    const a = results.albums.find((x) => x.id === top.id);
    if (!a) return null;
    [label, title, sub, open] = ["Album", a.title, [a.artist_name, a.year].filter(Boolean).join(" · "), () => onOpenAlbum(a)];
    playIt = async () => play(await albumTracks(a.id), 0);
  } else {
    const i = results.tracks.findIndex((x) => x.id === top.id);
    if (i < 0) return null;
    const t = results.tracks[i];
    [label, title, sub] = [t.media_type === "video" ? "Video" : "Track", t.title, [t.artist_name, t.album_title].filter(Boolean).join(" · ")];
    // A track found by search starts a radio station from it (it plays first).
    open = () => void startRadio({ title: t.title, artist: t.artist_name }).then(onPlayed);
    playIt = () => startRadio({ title: t.title, artist: t.artist_name }).then(() => undefined);
  }
  const subject = top.kind;
  return (
    <div className="top-card">
      <button className="top-open" onClick={open}>
        <Art trackId={top.id} subject={subject} px={512} className={subject === "artist" ? "top-art round" : "top-art"} />
        <span className="item-text">
          <span className="eyebrow">Top result · {label}</span>
          <span className="top-title">{title}</span>
          <span className="hint">{sub}</span>
        </span>
      </button>
      {playIt && (
        <button
          className="play-round"
          aria-label={`Play ${title}`}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onPlayed();
            playIt!()
              .catch((e) => console.error(`playing the top result "${title}" failed`, e))
              .finally(() => setBusy(false));
          }}
        >
          <PlayIcon size={20} />
        </button>
      )}
    </div>
  );
}
