import { describe, it, expect } from "vitest";
import { pageView } from "../plugins/uiContextStore";
import { buildUiContext } from "../plugins/uiContext";

const ctx = (view: ReturnType<typeof pageView>, windowVisible = true) =>
  buildUiContext({ ...view, audioFullscreen: false, mini: false, windowVisible, windowFocused: windowVisible });

describe("ui context on mobile", () => {
  it("names Home and search in the desktop's views", () => {
    expect(ctx(pageView(undefined)).view).toBe("home");
    expect(ctx(pageView({ kind: "search" })).view).toBe("library");
  });

  it("is Now Playing only while it is open and the app is on screen", () => {
    expect(ctx(pageView({ kind: "nowPlaying" })).nowPlaying.visible).toBe(true);
    expect(ctx(pageView({ kind: "nowPlaying" }), false).nowPlaying.visible).toBe(false);
    expect(ctx(pageView({ kind: "queue" })).nowPlaying.visible).toBe(false);
  });

  it("names a detail page's subject", () => {
    const album = { id: 1, title: "Album", artist_id: 2, artist_name: "Band", year: null, track_count: 3, liked: 0 };
    const c = ctx(pageView({ kind: "album", album }));
    expect(c.view).toBe("album");
    expect(c.entity).toEqual({ kind: "album", name: "Album", artistName: "Band", albumTitle: null });
  });
});
