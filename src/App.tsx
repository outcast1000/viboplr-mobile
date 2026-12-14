import { useEffect, useMemo, useRef, useState } from "react";
import { HistoryPage } from "./history/HistoryPage";
import { Home } from "./home/Home";
import { LikedPage } from "./likes/LikedPage";
import { KindList, AlbumView, ArtistView, TagView } from "./library/Lists";
import { LibraryPage } from "./library/LibraryPage";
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
import { BackIcon, HomeIcon, LibraryIcon } from "./ui/icons";
import { UpdateProvider } from "./update/UpdateContext";
import { UpdateBanner } from "./update/UpdateViews";

type Tab = "home" | "library";

/** Two tabs, Home and Library (search lives at the top of Library). Pages
 *  push onto browser history so the system back gesture closes the top one
 *  (and never touches playback). */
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
  const [tab, setTab] = useState<Tab>("home");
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

  const switchTab = (t: Tab) => {
    // Library tapped again at its root opens search, as a search tab would.
    if (t === "library" && tab === "library" && stack.length === 0) {
      nav.push({ kind: "search" });
      return;
    }
    if (stack.length > 0) window.history.go(-stack.length);
    setStack([]);
    setTab(t);
    window.scrollTo(0, 0);
  };

  const top = stack[stack.length - 1];
  // What's on screen, for plugins (ui.getContext).
  useUiContextFeed(top, tab);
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
          {top?.kind === "settings" && <Settings />}
          {top?.kind === "pluginSettings" && <PluginSettingsPage pluginId={top.pluginId} />}
          {top?.kind === "nowPlaying" && <NowPlaying onOpenQueue={() => nav.push({ kind: "queue" })} onClose={nav.back} />}
          {top?.kind === "queue" && <QueueScreen />}
          {!top && tab === "home" && <Home />}
          {!top && tab === "library" && <LibraryPage />}
        </main>
        <div className="bottom">
          <NoticeBar />
          {!fullPlayer && <MiniPlayer onOpen={() => nav.push({ kind: "nowPlaying" })} />}
          {!fullPlayer && (
            <nav className="tabs" aria-label="Main">
              <button className={tab === "home" ? "tab active" : "tab"} onClick={() => switchTab("home")}>
                <HomeIcon />
                Home
              </button>
              <button className={tab === "library" ? "tab active" : "tab"} onClick={() => switchTab("library")}>
                <LibraryIcon />
                Library
              </button>
            </nav>
          )}
        </div>
      </div>
    </NavContext.Provider>
  );
}
