import { describe, expect, it } from "vitest";
import { lyricWindow } from "../info/InfoTabs";

describe("lyricWindow", () => {
  it("shows nothing without lines", () => {
    expect(lyricWindow(0, 0)).toEqual({ indices: [], focus: -1 });
  });
  it("previews the first lines before the singing starts", () => {
    expect(lyricWindow(5, -1)).toEqual({ indices: [0, 1], focus: -1 });
    expect(lyricWindow(1, -1)).toEqual({ indices: [0], focus: -1 });
  });
  it("shows the line before, the current line and the next", () => {
    expect(lyricWindow(5, 2)).toEqual({ indices: [1, 2, 3], focus: 2 });
  });
  it("clips at the ends", () => {
    expect(lyricWindow(5, 0)).toEqual({ indices: [0, 1], focus: 0 });
    expect(lyricWindow(5, 4)).toEqual({ indices: [3, 4], focus: 4 });
  });
});
