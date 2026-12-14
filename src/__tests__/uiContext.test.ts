import { describe, it, expect } from "vitest";
import { pageView } from "../plugins/uiContextStore";
import { buildUiContext } from "../plugins/uiContext";

const ctx = (view: ReturnType<typeof pageView>, windowVisible = true) =>
  buildUiContext({ ...view, audioFullscreen: false, mini: false, windowVisible, windowFocused: windowVisible });

describe("ui context on mobile", () => {
  it("names the tabs' roots in the desktop's views", () => {
    expect(ctx(pageView(undefined, "home")).view).toBe("home");
    expect(ctx(pageView(undefined, "library")).view).toBe("library");
  });

  it("is Now Playing only while it is open and the app is on screen", () => {
    expect(ctx(pageView({ kind: "nowPlaying" }, "home")).nowPlaying.visible).toBe(true);
    expect(ctx(pageView({ kind: "nowPlaying" }, "home"), false).nowPlaying.visible).toBe(false);
    expect(ctx(pageView({ kind: "queue" }, "home")).nowPlaying.visible).toBe(false);
  });

  it("names a detail page's subject", () => {
    const album = { id: 1, title: "Album", artist_id: 2, artist_name: "Band", year: null, track_count: 3, liked: 0 };
    const c = ctx(pageView({ kind: "album", album }, "library"));
    expect(c.view).toBe("album");
    expect(c.entity).toEqual({ kind: "album", name: "Album", artistName: "Band", albumTitle: null });
  });
});
