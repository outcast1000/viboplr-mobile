import { describe, expect, it, vi } from "vitest";
import { addRecent, parseRecents, removeRecent, RECENTS_MAX, type Recent } from "../search/recents";

const q = (text: string): Recent => ({ kind: "query", text });
const artist = (id: number): Recent => ({ kind: "artist", id, title: `A${id}`, subtitle: null });

describe("recent searches", () => {
  it("puts the newest first and moves a repeat to the top", () => {
    let list: Recent[] = [];
    list = addRecent(list, q("radiohead"));
    list = addRecent(list, artist(1));
    list = addRecent(list, q("Radiohead "));
    expect(list).toEqual([q("Radiohead "), artist(1)]);
  });

  it("keeps at most RECENTS_MAX and ignores a blank query", () => {
    let list: Recent[] = [];
    for (let i = 0; i < RECENTS_MAX + 3; i++) list = addRecent(list, artist(i));
    expect(list).toHaveLength(RECENTS_MAX);
    expect(list[0]).toEqual(artist(RECENTS_MAX + 2));
    expect(addRecent(list, q("   "))).toBe(list);
  });

  it("removes one entry", () => {
    expect(removeRecent([artist(1), q("x")], artist(1))).toEqual([q("x")]);
  });

  it("reads back what it saved and drops anything unreadable", () => {
    expect(parseRecents(JSON.stringify([q("a"), { kind: "album", id: "x" }, artist(2)]))).toEqual([q("a"), artist(2)]);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(parseRecents("{not json")).toEqual([]);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    expect(parseRecents(null)).toEqual([]);
  });
});
