import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { isPlaylistFile, stationAtAddress, type StationFile } from "../liveRadio/api";
import { identified, stationsIn } from "../liveRadio/OpenStation";
import { pickMark, playMark, queuePlay, queueInsert } from "../queue/api";
import { parseStationLink } from "../utils/appLinks";
import { differentStations, stationHost, stationName, stationUrl } from "../utils/stationOpen";

beforeEach(() => void invoke.mockReset());

// The desktop's cases (appLinks.test.ts), its station links.
describe("parseStationLink", () => {
  it("parses station links", () => {
    expect(parseStationLink("viboplr://station?url=https%3A%2F%2Fice.example%2Flive%3Fa%3D1&name=Night%0AFM")).toEqual({
      url: "https://ice.example/live?a=1", name: "Night FM",
    });
    expect(parseStationLink("viboplr://station/?url=http://ice.example/")).toEqual({ url: "http://ice.example/", name: null });
  });

  it("finds no usable address in others, so the user is told", () => {
    for (const url of ["", "file:///etc/passwd", "javascript:alert(1)", "https://", "ice.example/live", `https://a/${"x".repeat(2048)}`]) {
      expect(parseStationLink(`viboplr://station?url=${encodeURIComponent(url)}`)).toBeNull();
    }
    expect(parseStationLink("viboplr://station")).toBeNull();
    expect(stationsIn({ kind: "link", link: "viboplr://station" })).toBe("That link has no valid station address.");
  });
});

describe("addresses and names", () => {
  it("an address in Search is http or https, whole and without spaces", () => {
    expect(stationUrl(" https://ice.example/listen.pls ")).toBe("https://ice.example/listen.pls");
    for (const text of ["ice.example radio", "https://ice.example/ live", "ftp://ice.example", "http", "https://"]) expect(stationUrl(text)).toBeNull();
  });

  it("the host shown is the one the address goes to", () => {
    expect(stationHost("https://www.radio.example:8000/live?x")).toBe("radio.example");
    expect(stationHost("https://bbc.co.uk@evil.example/live")).toBe("evil.example");
    expect(stationHost("https://bbc.co.uk:x@evil.example/live")).toBe("evil.example");
  });

  it("a name is one plain line of a sane length", () => {
    expect(stationName(" Night\n\tFM\u0000 ")).toBe("Night FM");
    expect(stationName("x".repeat(500))).toHaveLength(200);
    expect(stationName(" ")).toBeNull();
  });

  it("tells a playlist file from a stream", () => {
    expect(isPlaylistFile("https://x/listen.PLS?sid=1")).toBe(true);
    expect(isPlaylistFile("https://x/a.m3u#t")).toBe(true);
    for (const url of ["https://x/live.m3u8", "https://x/live", "https://x/live?f=a.pls"]) expect(isPlaylistFile(url)).toBe(false);
  });
});

describe("the stations of a file", () => {
  const e = (url: string, name: string | null = null) => ({ url, name });
  const file = (f: StationFile) => stationsIn({ kind: "file", name: null, file: f });

  it("are the differently named ones; the rest are mirrors", () => {
    expect(differentStations([e("http://a"), e("http://b")])).toEqual([e("http://a")]);
    expect(differentStations([e("http://a"), e("http://b", "Jazz"), e("http://c")])).toEqual([e("http://b", "Jazz")]);
    expect(differentStations([e("http://a", "(#1 - 3/500) Groove"), e("http://b", "(#2 - 41/500) groove"), e("http://c", "Drone")])).toEqual([
      e("http://a", "Groove"), e("http://c", "Drone"),
    ]);
  });

  it("have usable addresses, or the user is told why there are none", () => {
    expect(file({ kind: "stations", entries: [e("http://a b", "Bad"), e("http://a", "A\nB")] })).toEqual([e("http://a", "A B")]);
    expect(file({ kind: "stations", entries: [] })).toMatch("Couldn't find a radio stream");
    expect(file({ kind: "playlist" })).toMatch("list of songs");
    expect(file({ kind: "hls" })).toMatch(".m3u8");
    expect(file({ kind: "tooLarge" })).toMatch("too large");
    expect(file({ kind: "unreadable" })).toMatch("Couldn't read");
  });
});

describe("naming an opened station", () => {
  const address = { url: "https://www.ice.example/live", name: "Link's name" };

  it("is the directory's answer, when there is one", async () => {
    const listed = { ...stationAtAddress(address), id: "u", uuid: "u", name: "Listed" };
    invoke.mockResolvedValue(listed);
    expect(await identified(address)).toBe(listed);
    // The name on the link is never sent.
    expect(invoke.mock.calls).toEqual([["live_radio_identify", { url: address.url }]]);
  });

  it("is the name given, else the host, when the directory has none, fails or is slow", async () => {
    invoke.mockResolvedValue(null);
    expect(await identified(address)).toMatchObject({ id: address.url, uuid: null, name: "Link's name", url: address.url });
    expect((await identified({ ...address, name: null })).name).toBe("ice.example");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    invoke.mockRejectedValue("Couldn't reach the station directory");
    expect((await identified(address)).name).toBe("Link's name");
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
    invoke.mockReturnValue(new Promise(() => {}));
    expect((await identified(address, 5)).name).toBe("Link's name");
  });
});

it("starting something marks it, so an earlier pick still being looked up is dropped", () => {
  invoke.mockResolvedValue({});
  const mark = playMark();
  void queueInsert([1]);
  expect(playMark()).toBe(mark);
  void queuePlay([1], 0);
  expect(playMark()).not.toBe(mark);
  // Two picks, each looked up first: only the newer one still holds its mark.
  const first = pickMark();
  const second = pickMark();
  expect([first, second].map((m) => m === playMark())).toEqual([false, true]);
});
