// Copied from ViboPLR src/__tests__/historyView.test.ts @ d0c97b9e; trimmed for mobile.
import { describe, it, expect } from "vitest";
import { playedAgo, playsLabel, rangeSinceTs } from "../history/historyView";

describe("rangeSinceTs", () => {
  it("is null for all time and counts back whole days otherwise", () => {
    expect(rangeSinceTs("all-time", 1_000_000_000)).toBeNull();
    expect(rangeSinceTs("30-days", 1_000_000_000)).toBe(1_000_000_000 - 30 * 86400);
    expect(rangeSinceTs("year", 1_000_000_000)).toBe(1_000_000_000 - 365 * 86400);
  });
});

it("playsLabel", () => {
  expect(playsLabel(1)).toBe("1 play");
  expect(playsLabel(0)).toBe("0 plays");
  expect(playsLabel(12)).toBe("12 plays");
});

describe("playedAgo (mobile)", () => {
  // Local noon, so "today" and "yesterday" don't depend on the test machine's zone.
  const now = Math.floor(new Date(2026, 11, 13, 12, 0, 0).getTime() / 1000);
  it("counts minutes and hours today", () => {
    expect(playedAgo(now - 20, now)).toBe("Just now");
    expect(playedAgo(now - 12 * 60, now)).toBe("12 min ago");
    expect(playedAgo(now - 3 * 3600, now)).toBe("3 h ago");
  });
  it("says Yesterday, then the date", () => {
    expect(playedAgo(now - 20 * 3600, now)).toBe("Yesterday");
    expect(playedAgo(now - 5 * 86400, now)).not.toMatch(/ago|Yesterday/);
  });
});
