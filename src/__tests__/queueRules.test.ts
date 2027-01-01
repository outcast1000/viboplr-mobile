import { describe, it, expect } from "vitest";
import { countThresholdSecs, currentIndexOf, nextMode, playNextPosition, shuffledOrder } from "../queue/rules";
import type { QueueView } from "../queue/types";

const entry = (key: string) => ({ key, trackId: 1, title: key, artist: null, album: null, durationSecs: null, live: false, imageUrl: null });
const view = (keys: string[], index: number, inService: boolean): QueueView => ({
  entries: keys.map(entry),
  index,
  mode: "normal",
  positionMs: 0,
  inService,
});

describe("nextMode", () => {
  it("cycles normal → repeat-all → repeat-one → normal", () => {
    expect(nextMode("normal")).toBe("repeat-all");
    expect(nextMode("repeat-all")).toBe("repeat-one");
    expect(nextMode("repeat-one")).toBe("normal");
  });
});

describe("playNextPosition", () => {
  it("goes right after the playing entry", () => expect(playNextPosition(3)).toBe(4));
  it("takes an empty queue at the start", () => expect(playNextPosition(-1)).toBe(0));
});

describe("shuffledOrder", () => {
  it("keeps the playing entry first and every index once", () => {
    const order = shuffledOrder(6, 2, () => 0.3)!;
    expect(order[0]).toBe(2);
    expect([...order].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it("has nothing to do for fewer than two entries", () => {
    expect(shuffledOrder(1, 0)).toBeNull();
  });
});

describe("currentIndexOf", () => {
  it("follows the service's media id when it holds the queue", () => {
    expect(currentIndexOf(view(["a", "b", "c"], 0, true), { count: 3, mediaId: "c" })).toBe(2);
  });
  it("uses the restored index while the service doesn't hold the queue", () => {
    expect(currentIndexOf(view(["a", "b", "c"], 1, false), { count: 0, mediaId: null })).toBe(1);
  });
  it("falls back to the mirror's index when the media id is unknown", () => {
    expect(currentIndexOf(view(["a", "b"], 1, true), { count: 2, mediaId: "zz" })).toBe(1);
  });
  it("is -1 for an empty queue", () => {
    expect(currentIndexOf(view([], -1, false), null)).toBe(-1);
  });
});

import { dropIndex, movedRow } from "../ui/rowDrag";

describe("dropIndex", () => {
  it("moves a row by whole row heights, rounded", () => {
    expect(dropIndex(2, 0, 50, 6)).toBe(2);
    expect(dropIndex(2, 80, 50, 6)).toBe(4);
    expect(dropIndex(2, -60, 50, 6)).toBe(1);
  });
  it("stays inside the queue", () => {
    expect(dropIndex(0, -500, 50, 6)).toBe(0);
    expect(dropIndex(5, 500, 50, 6)).toBe(5);
  });
  it("is where the row then is", () => {
    expect(movedRow(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(movedRow(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
  });
});

describe("countThresholdSecs", () => {
  it("is half the track or 4 minutes, and nothing under 30 s", () => {
    expect(countThresholdSecs(null)).toBeNull();
    expect(countThresholdSecs(29)).toBeNull();
    expect(countThresholdSecs(30)).toBe(15);
    expect(countThresholdSecs(200)).toBe(100);
    expect(countThresholdSecs(600)).toBe(240);
  });
});

import { stationQueue } from "../radio/radio";
describe("stationQueue", () => {
  it("plays the station's library tracks in order, the seed first", () => {
    const t = (id: number) => ({ id }) as never;
    expect(stationQueue({ seedInLibrary: true, tracks: [t(7), t(3), t(9)] })).toEqual([7, 3, 9]);
    expect(stationQueue({ seedInLibrary: false, tracks: [] })).toEqual([]);
  });
});
