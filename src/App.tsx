import { useEffect, useMemo, useRef, useState } from "react";
import { HistoryPage } from "./history/HistoryPage";
import { Home } from "./home/Home";
import { LikedPage } from "./likes/LikedPage";
import { DownloadsPage } from "./downloads/DownloadsPage";
import { KindList, AlbumView, ArtistView, TagView } from "./library/Lists";
import { NavContext, type Nav, type Page } from "./nav";
import { MiniPlayer } from "./player/MiniPlayer";
import { NoticeBar } from "./player/NoticeBar";
import { NowPlaying } from "./player/NowPlaying";
import { PlayerProvider } from "./player/PlayerContext";
import { PluginHost } from "./plugins/PluginHost";
import { setPluginNavigator } from "./plugins/navigate";
import { useUiContextFeed } from "./plugins/uiContextStore";
import { QueueScreen } from "./player/QueueScreen";
import { SearchPage } from "./search/SearchPage";
import { Settings } from "./settings/Settings";
import { PluginSettingsPage } from "./plugins/PluginSettingsPage";
import { PluginViewPage } from "./plugins/PluginViewPage";
import { BackIcon } from "./ui/icons";
import { UpdateProvider } from "./update/UpdateContext";
import { UpdateBanner } from "./update/UpdateViews";

/** One root screen, Home (search on top, the library and the shelves), with
 *  pages pushed over it. Pages push onto browser history so the system back
 *  gesture closes the top one (and never touches playback). */
export default function App() {
  return (
    <PlayerProvider>
      <UpdateProvider>
        <PluginHost />
        <Shell />
      </UpdateProvider>
    </PlayerProvider>
  );
}

function Shell() {
  const [stack, setStack] = useState<Page[]>([]);
  const depth = useRef(0);
  depth.current = stack.length;

  useEffect(() => {
    const onPop = () => setStack((s) => s.slice(0, -1));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const nav: Nav = useMemo(
    () => ({
      push: (p: Page) => {
        window.history.pushState({ depth: depth.current + 1 }, "");
        setStack((s) => [...s, p]);
        window.scrollTo(0, 0);
      },
      back: () => window.history.back(),
    }),
    [],
  );

  // Plugins open pages too (ui.navigateToEntity).
  useEffect(() => {
    setPluginNavigator(nav.push);
    return () => setPluginNavigator(null);
  }, [nav]);

  const top = stack[stack.length - 1];
  // What's on screen, for plugins (ui.getContext).
  useUiContextFeed(top);
  const fullPlayer = top?.kind === "nowPlaying" || top?.kind === "queue";
  // Pages other than search carry a back button; search has its own in the field row.
  const withBack = top && top.kind !== "search" && top.kind !== "nowPlaying";

  return (
    <NavContext.Provider value={nav}>
      <div className="shell">
        {withBack && (
          <div className="topbar">
            <button className="icon ghost" aria-label="Back" onClick={nav.back}>
              <BackIcon />
            </button>
            {top.kind === "queue" && <span className="topbar-title">Queue</span>}
          </div>
        )}
        {!fullPlayer && <UpdateBanner />}
        <main className="app">
          {top?.kind === "album" && <AlbumView album={top.album} />}
          {top?.kind === "artist" && <ArtistView artist={top.artist} />}
          {top?.kind === "tag" && <TagView tag={top.tag} />}
          {top?.kind === "browse" && (
            <section>
              <div className="page-head">
                <h1>{top.title}</h1>
              </div>
              <KindList entity={top.entity} mediaType={top.mediaType} sort={top.sort} sortDir={top.sortDir} />
            </section>
          )}
          {top?.kind === "search" && <SearchPage initialQuery={top.query} />}
          {top?.kind === "history" && <HistoryPage />}
          {top?.kind === "liked" && <LikedPage />}
          {top?.kind === "downloads" && <DownloadsPage />}
          {top?.kind === "settings" && <Settings />}
          {top?.kind === "pluginSettings" && <PluginSettingsPage pluginId={top.pluginId} />}
          {top?.kind === "pluginView" && <PluginViewPage pluginId={top.pluginId} viewId={top.viewId} title={top.title} />}
          {top?.kind === "nowPlaying" && <NowPlaying onOpenQueue={() => nav.push({ kind: "queue" })} onClose={nav.back} />}
          {top?.kind === "queue" && <QueueScreen />}
          {!top && <Home />}
        </main>
        <div className="bottom">
          <NoticeBar />
          {!fullPlayer && <MiniPlayer onOpen={() => nav.push({ kind: "nowPlaying" })} />}
        </div>
      </div>
    </NavContext.Provider>
  );
}
