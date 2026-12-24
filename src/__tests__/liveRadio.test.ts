import { describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { stationRows } from "../liveRadio/LiveRadio";
import { playPluginTracks, toStation } from "../plugins/livePlay";
import { UNSUPPORTED_ON_MOBILE } from "../plugins/mobileRules";
import { cleanStreamTitle, onAir, parseStreamSong } from "../utils/liveStream";
import type { QueueEntry } from "../queue/types";
import streamSongs from "../../src-tauri/tests/fixtures/stream-songs.json";

const fm = { path: "https://fm.example/live", title: "Example FM", image_url: "https://fm.example/a.png", is_live: true };
const player = () => ({ playStations: vi.fn(async () => {}), play: vi.fn(async () => {}), showNotice: vi.fn() });
const entry = (over: Partial<QueueEntry>): QueueEntry => ({
  key: "e1", trackId: 0, title: "Example FM", artist: null, album: null, durationSecs: null, live: true, imageUrl: null, ...over,
});

describe("stream titles", () => {
  it("reads Artist - Title, and nothing out of the station's own name or a break", () => {
    expect(parseStreamSong("Air – La femme d'argent")).toEqual({ artistName: "Air", title: "La femme d'argent" });
    expect(parseStreamSong("Groove Salad - SomaFM", "SomaFM")).toBeNull();
    expect(parseStreamSong("Advert - Something")).toBeNull();
    expect(cleanStreamTitle(" - ", "FM", [])).toBeNull();
    expect(cleanStreamTitle("example fm", "Example FM", [])).toBeNull();
  });

  // The core reads the same titles (narration.rs), pinned by the same fixture.
  it.each(streamSongs)("reads $title on $station", ({ title, station, artist, song }) => {
    expect(parseStreamSong(title, station)).toEqual(song ? { artistName: artist, title: song } : null);
  });

  it("a station shows the song on the air, and is never itself the song", () => {
    expect(onAir(entry({}), "Air - Run")).toMatchObject({ title: "Run", subtitle: "Air · Example FM", song: { title: "Run", artist: "Air" } });
    expect(onAir(entry({}), "The Morning Show")).toEqual({ title: "The Morning Show", subtitle: "Example FM", song: null });
    expect(onAir(entry({}), null)).toEqual({ title: "Example FM", subtitle: "Live radio", song: null });
    expect(onAir(entry({ live: false, title: "Run", artist: "Air", album: "Talkie" }), null)).toMatchObject({ subtitle: "Air · Talkie", song: { title: "Run" } });
  });
});

describe("what Live Radio may play", () => {
  it("plays stations from their own address", async () => {
    const p = player();
    await playPluginTracks(p, [fm], 0);
    expect(p.playStations).toHaveBeenCalledWith([{ title: "Example FM", url: fm.path, imageUrl: fm.image_url }], 0);
    expect(toStation({ ...fm, path: "file:///x" })).toBeNull();
  });

  it("refuses any other address, loudly", async () => {
    const p = player();
    for (const t of [{ ...fm, is_live: false }, { title: "x", path: "ytdl://x" }, { ...fm, path: "file:///x" }]) {
      await expect(playPluginTracks(p, [t], 0)).rejects.toMatchObject({ code: UNSUPPORTED_ON_MOBILE });
    }
    expect(p.playStations).not.toHaveBeenCalled();
  });

  it("plays a heard song from the library, and says so when it isn't there", async () => {
    const p = player();
    invoke.mockResolvedValueOnce([{ id: 7 }]);
    await playPluginTracks(p, [{ title: "Run", artist_name: "Air" }], 0);
    expect(p.play).toHaveBeenCalledWith([7], 0);
    invoke.mockResolvedValueOnce([]);
    await playPluginTracks(p, [{ title: "Run", artist_name: "Air" }], 0);
    expect(p.showNotice).toHaveBeenCalledWith({ kind: "info", text: "“Run” isn't in your library." });
  });
});

describe("the plugin's lists", () => {
  it("reads its Home shelf and its search; a failure throws", () => {
    expect(stationRows({ status: "ok", items: [{ subtitle: "Jazz", tracks: [fm] }] })).toMatchObject([{ title: "Example FM", detail: "Jazz" }]);
    expect(stationRows({ status: "ok", tracks: [{ ...fm, snippet: "Pop" }, { title: "no address" }] })).toMatchObject([{ detail: "Pop" }]);
    expect(stationRows({ status: "empty" })).toEqual([]);
    expect(() => stationRows({ status: "error", message: "down" })).toThrow("down");
  });
});

describe("Live radio shelf kept for Home's first frame (#9)", () => {
  it("reads the kept favorites and popular shelves once", async () => {
    const { preloadLiveRadioShelf } = await import("../liveRadio/LiveRadio");
    invoke.mockReset();
    invoke.mockResolvedValueOnce([{ key: "live-radio", value: { rows: [], favorites: true }, fetchedAt: 1 }]);
    await preloadLiveRadioShelf();
    await preloadLiveRadioShelf();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("plugin_answers_get", { kind: "home_shelf", keys: ["live-radio", "live-radio:popular"] });
  });
});
