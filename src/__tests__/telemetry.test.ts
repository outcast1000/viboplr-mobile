// Adapted from ViboPLR src/__tests__/telemetryPageviews.test.ts @ 0626e32c.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import errorKinds from "../../src-tauri/tests/fixtures/error-kinds.json";
import type { Page } from "../nav";

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

type Telemetry = typeof import("../telemetry");

// Fresh module per test: the last-reported state is module-level.
async function load(): Promise<Telemetry> {
  vi.resetModules();
  return import("../telemetry");
}

function sent(command: string): Array<Record<string, unknown>> {
  return invoke.mock.calls.filter((c) => c[0] === command).map((c) => c[1] as Record<string, unknown>);
}
const pageviews = () => sent("telemetry_pageview").map((p) => p.url);

function show(t: Telemetry, path: string, key?: string): void {
  t.trackScreen(path, key);
  vi.advanceTimersByTime(t.SCREEN_SETTLE_MS);
}

beforeEach(() => {
  invoke.mockClear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const album = { kind: "album", album: { id: 7, title: "Abbey Road", artist_name: "The Beatles" } } as unknown as Page;
const artist = { kind: "artist", artist: { id: 3, name: "Björk" } } as unknown as Page;

describe("telemetryPath", () => {
  it("maps pages to coarse paths, never names or ids", async () => {
    const { telemetryPath } = await load();
    expect(telemetryPath(undefined)).toBe("/home");
    expect(telemetryPath(album)).toBe("/album");
    expect(telemetryPath(artist)).toBe("/artist");
    expect(telemetryPath({ kind: "search", query: "my secret query" })).toBe("/search");
    expect(telemetryPath({ kind: "nowPlaying" })).toBe("/now-playing");
    expect(telemetryPath({ kind: "settings" })).toBe("/settings");
    expect(telemetryPath({ kind: "settings", section: "servers" })).toBe("/settings/servers");
    expect(telemetryPath({ kind: "pluginSettings", pluginId: "community" })).toBe("/plugin/community/settings");
    expect(telemetryPath({ kind: "account", pluginId: "lastfm" })).toBe("/plugin/lastfm/account");
    const station = { kind: "station", station: { name: "Radio Paradise", url: "https://stream.example/rp" } } as unknown as Page;
    expect(telemetryPath(station)).toBe("/station");
    const browse = { kind: "browse", title: "Albums by Björk", entity: "album" } as unknown as Page;
    expect(telemetryPath(browse)).toBe("/browse");
  });

  it("names the Radio page by the tab it opens on", async () => {
    const t = await load();
    expect(t.telemetryPath({ kind: "radio" })).toBe("/radio/home");
    expect(t.telemetryPath({ kind: "radio", tab: "discover" })).toBe("/radio/discover");
  });
});

describe("pageviews", () => {
  it("are sent once a screen has settled, once per page", async () => {
    const t = await load();
    show(t, "/home", "page:0");
    show(t, "/home", "page:0");
    show(t, "/album", "page:1");
    show(t, "/album", "page:2");
    expect(pageviews()).toEqual(["/home", "/album", "/album"]);
  });

  it("drop a screen bounced before it settled", async () => {
    const t = await load();
    t.trackScreen("/artist", "page:1");
    vi.advanceTimersByTime(t.SCREEN_SETTLE_MS - 1);
    show(t, "/album", "page:2");
    expect(pageviews()).toEqual(["/album"]);
  });

  it("a radio tab switch is a view of its own, and so is coming back to it", async () => {
    const t = await load();
    t.trackRadioTab("home", "a");
    vi.advanceTimersByTime(t.SCREEN_SETTLE_MS);
    t.trackRadioTab("discover", "a");
    vi.advanceTimersByTime(t.SCREEN_SETTLE_MS);
    // Another Radio page on Home covers it, then back: A still shows Discover.
    t.trackRadioTab("home", "b");
    vi.advanceTimersByTime(t.SCREEN_SETTLE_MS);
    t.trackRadioTab("discover", "a");
    vi.advanceTimersByTime(t.SCREEN_SETTLE_MS);
    expect(pageviews()).toEqual(["/radio/home", "/radio/discover", "/radio/home", "/radio/discover"]);
  });
});

describe("events", () => {
  it("are filed under the screen they happened on", async () => {
    const t = await load();
    show(t, "/search");
    t.track("station_played", { source: t.stationSource() });
    expect(sent("telemetry_track")).toEqual([{ name: "station_played", url: "/search", props: { source: "search" } }]);
  });

  it("a station counts once it plays, from where it was started", async () => {
    const t = await load();
    t.stationStarting("radio_discover");
    t.notePlayback(null);
    expect(sent("telemetry_track")).toEqual([]);
    t.notePlayback("station");
    t.notePlayback("station");
    expect(sent("telemetry_track").map((p) => p.props)).toEqual([{ source: "radio_discover" }]);
    // One whose play failed isn't counted.
    t.stationStarting("search");
    t.stationFailed();
    t.notePlayback("station");
    expect(sent("telemetry_track")).toHaveLength(1);
    // One that never played (a song came first) isn't counted.
    t.stationStarting("home");
    t.notePlayback("song");
    t.notePlayback("station");
    expect(sent("telemetry_track")).toHaveLength(1);
  });

  it("name where a station was started from, never which one", async () => {
    const { stationSource } = await load();
    expect(stationSource("/home")).toBe("home");
    expect(stationSource("/radio/discover")).toBe("radio_discover");
    expect(stationSource("/station")).toBe("station");
    expect(stationSource("/settings")).toBe("other");
  });

  it("repeating failures are capped per launch", async () => {
    const t = await load();
    for (let i = 0; i < t.CAPPED_EVENT_LIMIT + 5; i++) t.track("app_error", { error_kind: "network", where: "window" });
    expect(sent("telemetry_track")).toHaveLength(t.CAPPED_EVENT_LIMIT);
  });

  it("a failed send is logged once, never thrown", async () => {
    const t = await load();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    invoke.mockImplementation(() => Promise.reject(new Error("offline")));
    t.track("station_played", { source: "home" });
    t.track("station_played", { source: "home" });
    await vi.runAllTimersAsync();
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
    invoke.mockImplementation(() => Promise.resolve());
  });
});

describe("classifyErrorKind", () => {
  it("agrees with the core on the shared fixture", async () => {
    const { classifyErrorKind } = await import("../utils/errorKind");
    for (const [message, kind] of errorKinds as [string, string][]) {
      expect(classifyErrorKind(message), message).toBe(kind);
    }
  });

  it("never returns any part of the message", async () => {
    const { classifyErrorKind } = await import("../utils/errorKind");
    expect(classifyErrorKind(new Error("Couldn't reach https://music.example.com for Hey Jude"))).toBe("unknown");
    expect(classifyErrorKind({ message: "fetch failed" })).toBe("network");
    expect(classifyErrorKind(null)).toBe("unknown");
  });
});
