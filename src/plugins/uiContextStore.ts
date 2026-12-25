// What the user is looking at, for plugins (`api.ui.getContext`,
// `ui.onContextChanged`): mobile's pages named in the desktop's vocabulary
// (uiContext.ts), held here for the API to read, and announced to plugins
// once it settles. Follows the desktop's hooks/useUiContext.ts.
import { useEffect, useMemo, useState } from "react";
import type { Page } from "../nav";
import { buildUiContext, uiContextAnnounceKey, uiContextKey, type UiContext, type UiContextEntity } from "./uiContext";
import { events } from "./events";

/** How long the context must hold still before a change is announced, so
 *  paging quickly through screens is one announcement (desktop UI_CONTEXT_SETTLE_MS). */
export const UI_CONTEXT_SETTLE_MS = 300;

let current: UiContext | null = null;
let announced: string | null = null;
let timer: number | undefined;

/** The context now, or null before the app has drawn its first screen. */
export function getUiContext(): UiContext | null {
  return current;
}

function setUiContext(ctx: UiContext) {
  current = ctx;
  const key = uiContextAnnounceKey(ctx);
  window.clearTimeout(timer);
  if (announced === null) {
    // The first context is the starting point, not a change.
    announced = key;
    return;
  }
  if (announced === key) return;
  timer = window.setTimeout(() => {
    announced = key;
    void events.emit("contextChanged", ctx);
  }, UI_CONTEXT_SETTLE_MS);
}

/** A page (or Home, the root) in the desktop's view names. */
export function pageView(top: Page | undefined): { view: string; entity: UiContextEntity | null } {
  if (!top) return { view: "home", entity: null };
  switch (top.kind) {
    case "album":
      return { view: "album", entity: { kind: "album", name: top.album.title, artistName: top.album.artist_name, albumTitle: null } };
    case "artist":
      return { view: "artist", entity: { kind: "artist", name: top.artist.name, artistName: null, albumTitle: null } };
    case "tag":
      return { view: "tag", entity: { kind: "tag", name: top.tag.name, artistName: null, albumTitle: null } };
    case "browse":
    case "search":
    case "liked":
      return { view: "search", entity: null };
    case "history":
      return { view: "history", entity: null };
    case "settings":
    case "account":
      return { view: "settings", entity: null };
    case "pluginSettings":
      return { view: "extensions", entity: null };
    // The desktop's name for the Live Radio plugin's screen, which the radio
    // pages are on mobile since it moved into the app (#11).
    case "radio":
    case "station":
      return { view: "plugin:live-radio:radio", entity: null };
    case "nowPlaying":
      return { view: "nowplaying", entity: null };
    case "queue":
    case "downloads":
      return { view: "other", entity: null };
  }
}

function windowPresence() {
  return { visible: document.visibilityState === "visible", focused: document.hasFocus() };
}

/** Keeps the context current from the shell's page stack and the window's presence. */
export function useUiContextFeed(top: Page | undefined): void {
  const [presence, setPresence] = useState(windowPresence);
  useEffect(() => {
    const update = () =>
      setPresence((prev) => {
        const next = windowPresence();
        return prev.visible === next.visible && prev.focused === next.focused ? prev : next;
      });
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);
  const { view, entity } = pageView(top);
  const ctx = buildUiContext({
    view,
    entity,
    audioFullscreen: false,
    mini: false,
    windowVisible: presence.visible,
    windowFocused: presence.focused,
  });
  const key = uiContextKey(ctx);
  const stable = useMemo(() => ctx, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setUiContext(stable), [stable]);
}
