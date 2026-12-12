import { useEffect, useState } from "react";
import { AlbumList, AlbumView, ArtistList, ArtistView } from "./library/Lists";
import type { Album, Artist } from "./library/api";
import { MiniPlayer } from "./player/MiniPlayer";
import { NoticeBar } from "./player/NoticeBar";
import { NowPlaying } from "./player/NowPlaying";
import { PlayerProvider } from "./player/PlayerContext";
import { QueueScreen } from "./player/QueueScreen";
import { Servers } from "./servers/Servers";

type Tab = "albums" | "artists" | "servers";
type Page =
  | { kind: "album"; album: Album }
  | { kind: "artist"; artist: Artist }
  | { kind: "nowPlaying" }
  | { kind: "queue" };

/** Browse the synced library and play it. Pages push onto browser history so
 *  the system back gesture closes the top one (and never touches playback). */
export default function App() {
  return (
    <PlayerProvider>
      <Shell />
    </PlayerProvider>
  );
}

function Shell() {
  const [tab, setTab] = useState<Tab>("albums");
  const [stack, setStack] = useState<Page[]>([]);

  useEffect(() => {
    const onPop = () => setStack((s) => s.slice(0, -1));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const push = (p: Page) => {
    window.history.pushState({ depth: stack.length + 1 }, "");
    setStack((s) => [...s, p]);
    window.scrollTo(0, 0);
  };
  const switchTab = (t: Tab) => {
    if (stack.length > 0) window.history.go(-stack.length);
    setStack([]);
    setTab(t);
  };

  const top = stack[stack.length - 1];
  const fullPlayer = top?.kind === "nowPlaying" || top?.kind === "queue";
  return (
    <div className="shell">
      <main className="app">
        {top?.kind === "album" && <AlbumView album={top.album} />}
        {top?.kind === "artist" && (
          <ArtistView artist={top.artist} onOpenAlbum={(album) => push({ kind: "album", album })} />
        )}
        {top?.kind === "nowPlaying" && <NowPlaying onOpenQueue={() => push({ kind: "queue" })} />}
        {top?.kind === "queue" && <QueueScreen />}
        {!top && (
          <>
            <h1>{tab === "albums" ? "Albums" : tab === "artists" ? "Artists" : "Vibo"}</h1>
            {tab === "albums" && <AlbumList artistId={null} onOpen={(album) => push({ kind: "album", album })} />}
            {tab === "artists" && <ArtistList onOpen={(artist) => push({ kind: "artist", artist })} />}
            {tab === "servers" && <Servers />}
          </>
        )}
      </main>
      <div className="bottom">
        <NoticeBar />
        {!fullPlayer && <MiniPlayer onOpen={() => push({ kind: "nowPlaying" })} />}
        <nav className="tabs">
          {(["albums", "artists", "servers"] as const).map((t) => (
            <button key={t} className={t === tab && !top ? "tab active" : "tab"} onClick={() => switchTab(t)}>
              {t === "albums" ? "Albums" : t === "artists" ? "Artists" : "Servers"}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
