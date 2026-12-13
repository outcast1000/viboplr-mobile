import { describe, expect, it } from "vitest";
import { decades, forgottenMixName, madeForYou, trackCountLabel, type HomeMix } from "../home/api";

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
