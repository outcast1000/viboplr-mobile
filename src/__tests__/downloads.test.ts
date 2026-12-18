import { describe, expect, it } from "vitest";
import { albumDownloadState, formatBytes, progressPercent, unfinishedIds, type TrackDownload } from "../downloads/api";

describe("downloads", () => {
  it("formats sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(12_300)).toBe("12.3 KB");
    expect(formatBytes(820_000_000)).toBe("820 MB");
    expect(formatBytes(1_400_000_000)).toBe("1.4 GB");
  });

  it("progress is a percent below 100, or unknown", () => {
    expect(progressPercent(null)).toBeNull();
    expect(progressPercent({ path: "p", trackId: 1, downloaded: 5, total: null })).toBeNull();
    expect(progressPercent({ path: "p", trackId: 1, downloaded: 50, total: 200 })).toBe(25);
    expect(progressPercent({ path: "p", trackId: 1, downloaded: 200, total: 200 })).toBe(99);
  });

  it("an album is downloaded when all its tracks are", () => {
    const s = (entries: [number, TrackDownload["state"]][]) =>
      new Map(entries.map(([id, state]) => [id, (state === "failed" ? { state, error: "x" } : { state }) as TrackDownload]));
    expect(albumDownloadState([], new Map())).toBe("none");
    expect(albumDownloadState([1, 2], s([]))).toBe("none");
    expect(albumDownloadState([1, 2], s([[1, "done"], [2, "done"]]))).toBe("done");
    expect(albumDownloadState([1, 2], s([[1, "done"], [2, "queued"]]))).toBe("active");
    expect(albumDownloadState([1, 2], s([[1, "done"], [2, "failed"]]))).toBe("partial");
  });

  it("cancelling an album leaves its finished songs", () => {
    const states = new Map<number, TrackDownload>([
      [1, { state: "done" }],
      [2, { state: "queued" }],
      [3, { state: "downloading" }],
      [4, { state: "failed", error: "x" }],
    ]);
    expect(unfinishedIds([1, 2, 3, 4, 5], states)).toEqual([2, 3, 4]);
  });
});
