import { describe, expect, it } from "vitest";
import { likeChoice, likeMenuItems } from "../likes/api";

describe("like menu", () => {
  it("labels follow the state", () => {
    expect(likeMenuItems(0, "Liked songs").map((i) => i.label)).toEqual(["Add to Liked songs", "Dislike"]);
    expect(likeMenuItems(1, "Liked songs").map((i) => i.label)).toEqual(["Remove from Liked songs", "Dislike"]);
    expect(likeMenuItems(-1, "Liked albums").map((i) => i.label)).toEqual(["Add to Liked albums", "Remove dislike"]);
  });

  it("a like replaces a dislike and the reverse; picking the same again clears it", () => {
    expect(likeChoice(0, "like", "Liked songs")?.next).toBe(1);
    expect(likeChoice(1, "like", "Liked songs")?.next).toBe(0);
    expect(likeChoice(-1, "like", "Liked songs")?.next).toBe(1);
    expect(likeChoice(0, "dislike", "Liked songs")?.next).toBe(-1);
    expect(likeChoice(1, "dislike", "Liked songs")?.next).toBe(-1);
    expect(likeChoice(-1, "dislike", "Liked songs")?.next).toBe(0);
    expect(likeChoice(1, "queue", "Liked songs")).toBeNull();
    expect(likeChoice(0, null, "Liked songs")).toBeNull();
  });
});
