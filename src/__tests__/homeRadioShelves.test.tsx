import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../nav", () => ({ useNav: () => ({ push: () => {}, back: () => {} }) }));
vi.mock("../liveRadio/hooks", () => ({
  onRadioChanges: () => () => {},
  useMine: () => ({ mine: null, error: null }),
  useOnAir: () => () => null,
  usePlayStation: () => () => {},
  useStationMenu: () => () => {},
}));

import type { Shelves, Station } from "../liveRadio/api";
import { asking, changed, edited, failed, favoritesCame, opened, suggestedCame, UNREAD } from "../liveRadio/shelves";

const st = (id: string, over: Partial<Station> = {}): Station => ({
  id, uuid: id, name: `Station ${id}`, url: `https://${id}`, image: null, country: null, tags: [], codec: null, bitrate: null, ...over,
});
const shelves = (favorites: string[], suggested: string[]): Shelves => ({ favorites: favorites.map((id) => st(id)), suggested: suggested.map((id) => st(id)) });
const ids = (v: Shelves) => [v.favorites.map((s) => s.id).join(""), v.suggested.map((s) => s.id).join("")];

describe("what Home's radio shelves show is settled when it opens (#32, #9)", () => {
  it("starring the first station on Home moves nothing until the next opening", () => {
    const home = opened(UNREAD, shelves([], ["a", "b", "c"]));
    const after = edited(changed(home), shelves(["a"], ["b", "c"]));
    expect(ids(after)).toEqual(["", "abc"]);
    // Suggestions that were on their way leave the star out: they wait too.
    const late = suggestedCame(after, shelves(["a"], ["b", "c", "d"]));
    expect(ids(late)).toEqual(["", "abc"]);
    expect(late.suggestedAsk).toEqual({ asking: false, error: null });
    expect(ids(opened(late, shelves(["a"], ["b", "c", "d"])))).toEqual(["a", "bcd"]);
  });

  it("unstarring keeps the favorite in place, and never suggests it beside itself", () => {
    const home = opened(UNREAD, shelves(["a", "b"], []));
    const after = changed(home);
    expect(ids(edited(after, shelves(["b"], ["a", "c"])))).toEqual(["ab", ""]);
    expect(ids(suggestedCame(after, shelves(["b"], ["a", "c"])))).toEqual(["ab", "c"]);
    expect(ids(opened(after, shelves([], ["a", "c"])))).toEqual(["", "ac"]);
  });

  it("a new name or note, and a refresh, change the favorites in place", () => {
    const home = opened(UNREAD, shelves(["a", "b"], ["c"]));
    const named = edited(changed(home), { favorites: [st("b"), st("a", { name: "Mine", note: "Jazz" }), st("z")], suggested: [] });
    expect(named.favorites.map((s) => s.name)).toEqual(["Mine", "Station b"]);
    expect(named.favorites[0].note).toBe("Jazz");
    expect(ids(named)).toEqual(["ab", "c"]);
    // Under another id at the same address, as one starred again can be.
    expect(favoritesCame(home, [st("new", { url: "https://a", offline: true })]).favorites.map((s) => s.offline)).toEqual([true, undefined]);
  });

  it("one of two copies of a stream gone leaves the other drawn once", () => {
    const copies = [st("a", { url: "https://same", note: "One" }), st("b", { url: "https://same", note: "Two" })];
    const home = opened(UNREAD, { favorites: copies, suggested: [] });
    const after = edited(changed(home), { favorites: [copies[0]], suggested: [] });
    expect(after.favorites.map((s) => [s.id, s.note])).toEqual([["a", "One"], ["b", "Two"]]);
  });

  it("fresh suggestions take the kept ones' place, without the favorites shown", () => {
    const home = opened(UNREAD, shelves(["a"], ["b"]));
    expect(ids(suggestedCame(home, shelves(["a"], ["a", "c"])))).toEqual(["a", "c"]);
    // Asked for, though the kept ones couldn't be read.
    expect(ids(suggestedCame(UNREAD, shelves(["a"], ["c"])))).toEqual(["a", "c"]);
    // Nothing kept: the shown ones stay, less a new favorite.
    expect(ids(opened(home, shelves(["a", "b"], [])))).toEqual(["ab", ""]);
  });

  it("each shelf fails on its own, and what it shows stays", () => {
    const home = opened(UNREAD, shelves(["a"], ["b"]));
    const down = failed(asking(home, "suggested"), "suggested", "down");
    expect(ids(down)).toEqual(["a", "b"]);
    expect(down.favoritesAsk.error).toBeNull();
    expect(failed(home, "favorites", "down").suggestedAsk.error).toBeNull();
    expect(asking(down, "suggested").suggestedAsk).toEqual({ asking: true, error: "down" });
  });
});

describe("where Home's radio shelves go, on its first frame (#32)", () => {
  beforeEach(() => vi.resetModules());

  /** The headings and stations of the first frame, in order, drawn from what the core keeps. */
  async function firstFrame(kept: Shelves): Promise<string[]> {
    invoke.mockReset();
    invoke.mockResolvedValue(kept);
    const { LiveRadioShelves, preloadLiveRadioShelves } = await import("../liveRadio/LiveRadio");
    await preloadLiveRadioShelves();
    const html = renderToStaticMarkup(
      <LiveRadioShelves>
        <h2>Stations from your library</h2>
      </LiveRadioShelves>,
    );
    return [...html.matchAll(/<h2[^>]*>([^<]*)|class="tile-title">([^<]*)|(aria-busy)/g)].map((m) => m[1] ?? m[2] ?? "placeholders");
  }

  it("with favorites, Suggested radios goes after Stations from your library", async () => {
    expect(await firstFrame(shelves(["a"], ["b"]))).toEqual(["Favorite radios", "Station a", "Stations from your library", "Suggested radios", "Station b"]);
  });

  it("with no suggestions kept yet, placeholders hold their place", async () => {
    const frame = await firstFrame(shelves(["a"], []));
    expect(frame.slice(0, 5)).toEqual(["Favorite radios", "Station a", "Stations from your library", "Suggested radios", "placeholders"]);
  });

  it("with no favorites, the one shelf leads", async () => {
    expect(await firstFrame(shelves([], ["b"]))).toEqual(["Live radio", "Station b", "Stations from your library"]);
  });
});
