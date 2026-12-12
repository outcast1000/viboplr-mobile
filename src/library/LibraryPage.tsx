import { useNav, type Page } from "../nav";
import { SearchIcon } from "../ui/icons";
import { searchKind } from "./api";
import { AlbumShelf, Status, useLoad } from "./Lists";

type Browse = Extract<Page, { kind: "browse" }>;
const BROWSE: Browse[] = [
  { kind: "browse", title: "Artists", entity: "artists" },
  { kind: "browse", title: "Albums", entity: "albums" },
  { kind: "browse", title: "Songs", entity: "tracks", mediaType: "audio" },
  { kind: "browse", title: "Videos", entity: "tracks", mediaType: "video" },
  { kind: "browse", title: "Genres", entity: "tags" },
];

/** The Library tab: search on top, then ways to browse the whole library. */
export function LibraryPage() {
  const nav = useNav();
  const totals = useLoad(
    () => Promise.all([searchKind({ entity: "tracks", limit: 1 }), searchKind({ entity: "albums", limit: 1 })]),
    "library totals",
    [],
  );
  const recent = useLoad(() => searchKind({ entity: "albums", sort: "added", sortDir: "desc", limit: 12 }), "recently added albums", []);
  const tracks = totals.data?.[0].total ?? null;

  return (
    <section>
      <div className="page-head">
        <h1>Library</h1>
      </div>
      <div className="pad-x">
        <button className="field" onClick={() => nav.push({ kind: "search" })}>
          <SearchIcon size={20} />
          <span>Search your library</span>
        </button>
        {tracks != null && (
          <p className="hint field-note">
            {tracks.toLocaleString()} tracks · {totals.data![1].total.toLocaleString()} albums · works offline
          </p>
        )}
      </div>
      {tracks === 0 ? (
        <div className="empty-card">
          <p>Your library is empty. Add a Subsonic or Jellyfin server to sync it to this phone.</p>
          <button onClick={() => nav.push({ kind: "settings" })}>Add a server</button>
        </div>
      ) : (
        <>
          <h2 className="section-title">Browse</h2>
          <div className="chips wrap">
            {BROWSE.map((b) => (
              <button key={b.title} className="chip big" onClick={() => nav.push(b)}>
                {b.title}
              </button>
            ))}
          </div>
          <h2 className="section-title">Recently added</h2>
          <Status error={recent.error} loading={!recent.data && !recent.error} empty={false} />
          {recent.data?.albums && <AlbumShelf albums={recent.data.albums} />}
        </>
      )}
    </section>
  );
}
