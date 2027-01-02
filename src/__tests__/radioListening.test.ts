import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../liveRadio/hooks", () => ({ onRadioChanges: () => () => {}, TabVisible: {} }));

import { subtitle, type ListenedStation, type Station } from "../liveRadio/api";
import { byListening, formatListened, listenedText, listenedTo, listenedTotal, monthKey, mostListened, topListened } from "../liveRadio/listening";

const st = (id: string, over: Partial<Station> = {}): Station => ({
  id, uuid: id, name: `Station ${id}`, url: `https://${id}`, image: null, country: null, tags: [], codec: null, bitrate: null, ...over,
});
const li = (id: string, secs: number, monthSecs = 0, over: Partial<Station> = {}): ListenedStation => ({ station: st(id, over), secs, monthSecs, listens: 1 });
const ids = (list: ListenedStation[]) => list.map((l) => l.station.id).join("");

describe("listening time (#29)", () => {
  it("is said as the plugin says it", () => {
    expect([60, 59 * 60 + 59, 3600, 9000, 43200, 9.96 * 3600, 130 * 3600].map(formatListened)).toEqual(["1 min", "59 min", "1 h", "2.5 h", "12 h", "10 h", "130 h"]);
    expect(listenedText(li("a", 43200, 600), false)).toBe("12 h listened");
    expect(listenedText(li("a", 43200, 600), true)).toBe("10 min this month");
    expect(monthKey(new Date(2027, 0, 31, 23, 59).getTime())).toBe("2027-01");
    expect(monthKey(new Date(2026, 11, 1).getTime())).toBe("2026-12");
  });

  it("ends a station's row", () => {
    expect(subtitle(st("a", { country: "France" }), null, 0, "Best", "12 h listened")).toBe("Best · France · 12 h listened");
    expect(subtitle(st("a"), null, 0, null, "12 h listened")).toBe("12 h listened");
    expect(subtitle(st("a"), null, 0, null, null)).toBe("Your station");
  });

  it("lists this month or all time, most first, without the ones under a minute", () => {
    const all = [li("a", 7200, 59), li("b", 3600, 3600), li("c", 7200, 120)];
    expect(ids(topListened(all, false))).toBe("acb");
    expect(ids(topListened(all, true))).toBe("bc");
    expect(listenedTotal(all, true)).toBe("This month: 1 h on 2 stations");
    expect(listenedTotal(all.slice(0, 1), false)).toBe("All time: 2 h on 1 station");
    expect(listenedTotal(all.slice(0, 1), true)).toBe("Nothing yet this month.");
    expect(mostListened(Array.from({ length: 12 }, (_, i) => li(String(i), 100 + i)), [], false)).toHaveLength(10);
  });

  it("a count that grows moves no row on screen and adds none", () => {
    const settled = [li("a", 200), li("b", 100)];
    const latest = [li("new", 5000), li("b", 900), li("a", 200)];
    expect(mostListened(settled, latest, false).map((l) => [l.station.id, l.secs])).toEqual([["a", 200], ["b", 900]]);
    expect(byListening([st("b"), st("a")], settled).map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("finds a station by its id, else by an address it had", () => {
    const list = [li("a", 100, 0, { url: "https://same" }), li("b", 200, 0, { url: "https://same", formerUrls: ["https://old"] })];
    expect(listenedTo(list, st("b", { url: "https://same" }))?.secs).toBe(200);
    expect(listenedTo(list, st("x", { url: "https://old", uuid: null }))?.secs).toBe(200);
    // The directory's other station, at an address this one had.
    expect(listenedTo(list, st("x", { url: "https://old" }))).toBeUndefined();
    expect(listenedTo(list, st("x", { url: "https://same" }))?.secs).toBe(100);
    expect(listenedTo(list, st("x"))).toBeUndefined();
  });

  it("the user's order breaks the favorites' ties", () => {
    expect(byListening([st("c"), st("a"), st("b")], [li("b", 100)]).map((s) => s.id)).toEqual(["b", "c", "a"]);
  });
});

describe("reading it", () => {
  beforeEach(() => vi.resetModules());

  it("an answer asked for before a clear doesn't bring the time back", async () => {
    const { clearListening, readListening } = await import("../liveRadio/listening");
    let answer = (_: unknown) => {};
    invoke.mockImplementation((cmd: string) => (cmd === "live_radio_listening" ? new Promise((r) => (answer = r)) : Promise.resolve()));
    const late = readListening();
    const cleared = await clearListening();
    expect(cleared.stations).toEqual([]);
    answer({ stations: [li("a", 100)], favoritesByListening: true });
    await late;
    // Still what the clear left, its order untouched by the old answer.
    const { setFavoritesByListening } = await import("../liveRadio/listening");
    invoke.mockRejectedValueOnce("no");
    await expect(setFavoritesByListening(true)).rejects.toBe("no");
    expect(await clearListening()).toMatchObject({ stations: [], favoritesByListening: false });
  });
});
