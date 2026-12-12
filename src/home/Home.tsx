import { searchKind, type Album } from "../library/api";
import { AlbumShelf, Status, useLoad } from "../library/Lists";
import { useNav } from "../nav";
import { Art } from "../player/Art";
import { PersonIcon } from "../ui/icons";

/** Home: one-tap shortcuts on top, then shelves. Today the library's newest
 *  albums; Continue, Radio and the desktop's mixes join as they are built. */
export function Home() {
  const nav = useNav();
  const latest = useLoad(() => searchKind({ entity: "albums", sort: "added", sortDir: "desc", limit: 18 }), "newest albums", []);
  const albums = latest.data?.albums ?? [];

  return (
    <section>
      <div className="page-head">
        <h1>Home</h1>
        <button className="avatar" aria-label="Settings and servers" onClick={() => nav.push({ kind: "settings" })}>
          <PersonIcon />
        </button>
      </div>
      <Status error={latest.error} loading={!latest.data && !latest.error} empty={false} />
      {latest.data && albums.length === 0 && (
        <div className="empty-card">
          <p>Add a Subsonic or Jellyfin server to start listening. Your library syncs to this phone, so it opens fast and works offline.</p>
          <button onClick={() => nav.push({ kind: "settings" })}>Add a server</button>
        </div>
      )}
      {albums.length > 0 && <QuickGrid albums={albums.slice(0, 6)} />}
      {albums.length > 6 && (
        <>
          <h2 className="section-title">Recently added</h2>
          <AlbumShelf albums={albums.slice(6)} />
        </>
      )}
    </section>
  );
}

/** Two columns of compact tiles: the things most likely tapped next. */
function QuickGrid({ albums }: { albums: Album[] }) {
  const nav = useNav();
  return (
    <div className="quick">
      {albums.map((a) => (
        <button key={a.id} className="quick-tile" onClick={() => nav.push({ kind: "album", album: a })}>
          <Art trackId={a.id} subject="album" px={128} className="quick-art" />
          <span className="quick-title">{a.title}</span>
        </button>
      ))}
    </div>
  );
}
