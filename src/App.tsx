import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HistoryPage } from "./history/HistoryPage";
import { Home } from "./home/Home";
import { LikedPage } from "./likes/LikedPage";
import { DownloadsPage } from "./downloads/DownloadsPage";
import { KindList, AlbumView, ArtistView, TagView } from "./library/Lists";
import { NavContext, useNav, type Nav, type Page } from "./nav";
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
import { AccountPage } from "./settings/Accounts";
import { EditFavoriteHost } from "./liveRadio/EditFavorite";
import { OpenStationHost } from "./liveRadio/OpenStation";
import { RadioPage } from "./liveRadio/RadioPage";
import { StationPage } from "./liveRadio/StationPage";
import { BackIcon } from "./ui/icons";
import { PageFrame } from "./ui/PageFrame";
import { UpdateProvider } from "./update/UpdateContext";
import { UpdateBanner } from "./update/UpdateViews";
import { useTelemetry } from "./useTelemetry";

/** One root screen, Home (search on top, the library and the shelves), with
 *  pages pushed over it. A covered page stays mounted, hidden (PageFrame), so
 *  back shows it as it was left. Pages push onto browser history so the system back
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
  const [stack, setStack] = useState<{ id: number; page: Page }[]>([]);
  const depth = useRef(0);
  depth.current = stack.length;
  const nextId = useRef(1);
  // Where each page was scrolled when the next one covered it; 0 is Home.
  const scrolls = useRef<number[]>([]);

  useEffect(() => {
    const onPop = () => setStack((s) => s.slice(0, -1));
    window.addEventListener("popstate", onPop);
    // The shell puts the scroll back itself, once the page is showing again.
    window.history.scrollRestoration = "manual";
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const nav: Nav = useMemo(
    () => ({
      push: (p: Page) => {
        window.history.pushState({ depth: depth.current + 1 }, "");
        scrolls.current[depth.current] = window.scrollY;
        scrolls.current.length = depth.current + 1;
        const id = nextId.current++;
        setStack((s) => [...s, { id, page: p }]);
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

  // The fixed bar's height (mini player, notices), which .shell leaves free at the end.
  const shell = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const measureBottom = useCallback(() => {
    shell.current?.style.setProperty("--bottom-bar", `${bottom.current?.offsetHeight ?? 0}px`);
  }, []);
  useLayoutEffect(() => {
    if (!bottom.current) return;
    const observer = new ResizeObserver(measureBottom);
    observer.observe(bottom.current, { box: "border-box" });
    return () => observer.disconnect();
  }, [measureBottom]);

  const topEntry = stack[stack.length - 1];
  const top = topEntry?.page;
  useLayoutEffect(() => {
    // First, or a page left at its end is put back short of it.
    measureBottom();
    window.scrollTo(0, scrolls.current[stack.length] ?? 0);
  }, [topEntry?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // What's on screen, for plugins (ui.getContext).
  useUiContextFeed(top);
  // Anonymous usage data: a pageview per screen (#13).
  useTelemetry(top, topEntry?.id);
  const fullPlayer = top?.kind === "nowPlaying" || top?.kind === "queue";
  // Pages other than search carry a back button; search has its own in the field row.
  const withBack = top && top.kind !== "search" && top.kind !== "nowPlaying";

  return (
    <NavContext.Provider value={nav}>
      <div className="shell" ref={shell}>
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
          <PageFrame active={!top} enter="none">
            <Home />
          </PageFrame>
          {stack.map((e) => (
            <PageFrame key={e.id} active={e === topEntry} enter={e.page.kind === "nowPlaying" ? "up" : "push"}>
              <PageView page={e.page} />
            </PageFrame>
          ))}
        </main>
        <div className="bottom" ref={bottom}>
          <NoticeBar />
          {!fullPlayer && <MiniPlayer onOpen={() => nav.push({ kind: "nowPlaying" })} />}
        </div>
      </div>
      <OpenStationHost />
      <EditFavoriteHost key={topEntry?.id ?? 0} />
    </NavContext.Provider>
  );
}

function PageView({ page }: { page: Page }) {
  const nav = useNav();
  switch (page.kind) {
    case "album":
      return <AlbumView album={page.album} />;
    case "artist":
      return <ArtistView artist={page.artist} />;
    case "tag":
      return <TagView tag={page.tag} />;
    case "browse":
      return (
        <section>
          <div className="page-head">
            <h1>{page.title}</h1>
          </div>
          <KindList entity={page.entity} mediaType={page.mediaType} sort={page.sort} sortDir={page.sortDir} />
        </section>
      );
    case "search":
      return <SearchPage initialQuery={page.query} />;
    case "history":
      return <HistoryPage />;
    case "liked":
      return <LikedPage />;
    case "downloads":
      return <DownloadsPage />;
    case "settings":
      return <Settings section={page.section} />;
    case "pluginSettings":
      return <PluginSettingsPage pluginId={page.pluginId} />;
    case "account":
      return <AccountPage pluginId={page.pluginId} />;
    case "radio":
      return <RadioPage tab={page.tab} query={page.query} genre={page.genre} similarTo={page.similarTo} />;
    case "station":
      return <StationPage station={page.station} played={page.played} />;
    case "nowPlaying":
      return <NowPlaying onOpenQueue={() => nav.push({ kind: "queue" })} onClose={nav.back} />;
    case "queue":
      return <QueueScreen />;
  }
}
