import { describe, expect, it } from "vitest";
import { decades, forgottenMixName, madeForYou, PICKS_TTL_MS, picksAreStale, trackCountLabel, type HomeMix } from "../home/api";

const mix = (id: number, kind: string): HomeMix => ({ id, name: kind, kind, tracks: [] });

describe("Home mix shelves (desktop useHome rules)", () => {
  const all = [mix(1, "auto:daily:a"), mix(2, "auto:decade:1990s"), mix(3, "auto:decade:1970s"), mix(4, "auto:genre:5"), mix(5, "auto:decade:x")];
  it("Made for you leaves the decades out, in the backend's order", () => {
    expect(madeForYou(all).map((m) => m.id)).toEqual([1, 4]);
  });
  it("Discover by decade lists the decades oldest first, skipping unreadable ones", () => {
    expect(decades(all).map((m) => m.id)).toEqual([3, 2]);
  });
  it("names and counts", () => {
    expect(forgottenMixName("Jazz")).toBe("Forgotten Jazz");
    expect(forgottenMixName(null)).toBe("Forgotten favorites mix");
    expect(trackCountLabel(1)).toBe("1 track");
    expect(trackCountLabel(3)).toBe("3 tracks");
  });
});

describe("picking Home's random shelves again", () => {
  const last = { at: 1000, tracks: 50 };
  it("keeps the tiles when the user comes back to an unchanged library", () => {
    expect(picksAreStale(last, 50, 1000 + PICKS_TTL_MS - 1)).toBe(false);
  });
  it("picks again when the library changed or the tiles are old", () => {
    expect(picksAreStale(last, 51, 1001)).toBe(true);
    expect(picksAreStale(last, 50, 1000 + PICKS_TTL_MS)).toBe(true);
  });
});
