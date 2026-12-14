// Copied from ViboPLR src/__tests__/cueSheet.test.ts @ b0749ef0; trimmed for mobile.
import { describe, expect, it } from "vitest";
import { activeCueIndex, cueCountBucket, cueCredit, cueEnd, cueImagesToPreload, cueErrorField, cuePastEndError, cueSheetDetails, cueTimingNote, cueWriteSong, CUE_WRITE_NEEDS_SONG, DEFAULT_CUE_SECS, sameCueSong, splitSheetMeta, type Cue } from "../utils/cueSheet";

const cues: Cue[] = [
  { at: 5, kind: "text", text: "intro" },
  { at: 12, until: 30, kind: "quote", text: "line", caption: "meaning" },
  { at: 20, kind: "text", text: "cuts the quote short" },
  { at: 60, until: 62, kind: "text", text: "brief" },
];

describe("cue timing", () => {
  it("defaults the dwell and never runs into the next cue", () => {
    expect(cueEnd(cues, 0)).toBe(5 + DEFAULT_CUE_SECS > 12 ? 12 : 5 + DEFAULT_CUE_SECS);
    expect(cueEnd(cues, 1)).toBe(20); // own until (30) cut by the next cue at 20
    expect(cueEnd(cues, 2)).toBe(20 + DEFAULT_CUE_SECS);
    expect(cueEnd(cues, 3)).toBe(62);
  });

  it("finds the card on screen, and nothing in the gaps", () => {
    expect(activeCueIndex(cues, 0)).toBe(-1);
    expect(activeCueIndex(cues, 5)).toBe(0);
    expect(activeCueIndex(cues, 11.9)).toBe(0);
    expect(activeCueIndex(cues, 12)).toBe(1);
    expect(activeCueIndex(cues, 25)).toBe(2);
    expect(activeCueIndex(cues, 45)).toBe(-1); // 2 ended at 30
    expect(activeCueIndex(cues, 61)).toBe(3);
    expect(activeCueIndex(cues, 62)).toBe(-1);
    expect(activeCueIndex([], 10)).toBe(-1);
  });

  it("matches songs the way the backend keys them", () => {
    expect(sameCueSong({ title: "Jóga", artistName: "Björk" }, { title: "joga", artistName: "BJORK" })).toBe(true);
    expect(sameCueSong({ title: "Joga", artistName: null }, { title: "joga" })).toBe(true);
    expect(sameCueSong({ title: "Joga", artistName: "Björk" }, { title: "Joga", artistName: "Other" })).toBe(false);
  });
});

// "cue context shaping" cut: cueContext.ts (what an assistant is shown) is not on mobile.

describe("cuePastEndError", () => {
  it("names the first cue past the song's end — the milliseconds-for-seconds mistake", () => {
    const sheet = { cues: [{ at: 12, kind: "text" }, { at: 65000, kind: "text" }] };
    expect(cuePastEndError(sheet, 268.9)).toBe(
      "cues[1].at is 65000s but the song is 269s long — times are seconds into the track, not milliseconds",
    );
  });

  it("checks camera moves too — a move past the end saves fine and never runs", () => {
    const sheet = { mode: "clip", camera: [{ at: 10, until: 20 }, { at: 30000, until: 40000 }], cues: [{ at: 12 }] };
    expect(cuePastEndError(sheet, 240)).toBe(
      "sheet.camera[1].at is 30000s but the song is 240s long — times are seconds into the track, not milliseconds",
    );
    expect(cuePastEndError({ ...sheet, camera: [{ at: 10, until: 20 }] }, 240)).toBeNull();
  });

  it("passes a sheet that fits, an unknown duration, and malformed input (the backend names those)", () => {
    expect(cuePastEndError({ cues: [{ at: 12 }, { at: 268 }] }, 268.9)).toBeNull();
    expect(cuePastEndError({ cues: [{ at: 65000 }] }, null)).toBeNull();
    expect(cuePastEndError({ cues: [{ at: "1:05" }] }, 268.9)).toBeNull();
    expect(cuePastEndError("nonsense", 268.9)).toBeNull();
  });

  it("reads a bare cue array, which the backend also accepts", () => {
    expect(cuePastEndError([{ at: 300 }], 268.9)).toMatch(/^cues\[0\]\.at is 300s/);
  });
});

describe("cue telemetry labels", () => {
  it("names only a known field, never the message", () => {
    expect(cueErrorField("cues[3].color must be one of light, dark")).toBe("color");
    expect(cueErrorField("cues[0].keyframes[2].t must be between 0 and 5")).toBe("keyframes");
    expect(cueErrorField("cues[1].at is 65000s but the song is 269s long")).toBe("at");
    expect(cueErrorField("cues[2] is a text cue and needs text")).toBe("cue");
    expect(cueErrorField("cues[2].myPrivateNote must be")).toBe("other");
    expect(cueErrorField("sheet.mode must be one of cards, clip")).toBe("sheet");
    expect(cueErrorField("database is locked")).toBe("other");
  });

  it("buckets cue counts", () => {
    expect([1, 9, 10, 29, 30, 200].map(cueCountBucket)).toEqual(["1-9", "1-9", "10-29", "10-29", "30-99", "100+"]);
  });
});

describe("cueWriteSong", () => {
  it("never falls back to what's playing: a write names its song", () => {
    // The bug this pins: an assistant wrote a sheet for one song and saved it
    // without a title after playback had moved on — it replaced the sheet of
    // the song playing by then.
    expect(() => cueWriteSong({}, null)).toThrow(CUE_WRITE_NEEDS_SONG);
    expect(() => cueWriteSong({ title: "  ", artistName: "Pearl Jam" }, null)).toThrow(CUE_WRITE_NEEDS_SONG);
    expect(() => cueWriteSong({ artistName: "Pearl Jam" }, null)).toThrow(CUE_WRITE_NEEDS_SONG);
    expect(() => cueWriteSong({}, {})).toThrow(CUE_WRITE_NEEDS_SONG);
  });

  it("needs the artist too — a sheet filed without one is never found", () => {
    expect(() => cueWriteSong({ title: "Jeremy" }, null)).toThrow(CUE_WRITE_NEEDS_SONG);
    expect(() => cueWriteSong({}, { title: "Jeremy" })).toThrow(CUE_WRITE_NEEDS_SONG);
  });

  it("takes each field from the request, else the sheet's track block", () => {
    expect(cueWriteSong({ title: " Jeremy ", artistName: "Pearl Jam" }, null)).toEqual({ title: "Jeremy", artistName: "Pearl Jam" });
    expect(cueWriteSong({}, { title: "Jeremy", artistName: "Pearl Jam" })).toEqual({ title: "Jeremy", artistName: "Pearl Jam" });
    expect(cueWriteSong({ artistName: "Pearl Jam" }, { title: "Jeremy" })).toEqual({ title: "Jeremy", artistName: "Pearl Jam" });
    expect(cueWriteSong({ title: "Jeremy" }, { title: "Jeremy", artistName: "Pearl Jam" })).toEqual({ title: "Jeremy", artistName: "Pearl Jam" });
    // A block that leaves the artist out has nothing to disagree with.
    expect(cueWriteSong({ title: "Jeremy", artistName: "Pearl Jam" }, { title: "Jeremy" })).toEqual({ title: "Jeremy", artistName: "Pearl Jam" });
    // Accents and case are the same song.
    expect(cueWriteSong({ title: "joga" }, { title: "Jóga", artistName: "Björk" })).toEqual({ title: "joga", artistName: "Björk" });
  });

  it("refuses a request and a block that name different songs", () => {
    expect(() => cueWriteSong({ title: "Jeremy", artistName: "Pearl Jam" }, { title: "One Of These Days", artistName: "Pink Floyd" }))
      .toThrow("different song");
    expect(() => cueWriteSong({ artistName: "Pearl Jam" }, { title: "Jeremy", artistName: "Pink Floyd" })).toThrow("different song");
  });
});

describe("sheet metadata", () => {
  const CUES = [{ at: 1, text: "hi" }];

  it("splits track and author off the cues, which go on unchanged", () => {
    const track = { title: " Jóga ", artistName: "Björk", albumName: "Homogenic", durationSecs: 305 };
    expect(splitSheetMeta({ mode: "clip", track, author: "Claude", cues: CUES })).toEqual({
      sheet: { mode: "clip", cues: CUES },
      track: { title: "Jóga", artistName: "Björk", albumName: "Homogenic", durationSecs: 305 },
      author: "Claude",
    });
    expect(splitSheetMeta(CUES)).toEqual({ sheet: CUES, track: null, author: null });
    expect(splitSheetMeta({ cues: CUES })).toEqual({ sheet: { cues: CUES }, track: null, author: null });
  });

  it("refuses a malformed block, naming the field", () => {
    expect(() => splitSheetMeta({ track: "Jóga", cues: CUES })).toThrow("sheet.track must be an object");
    expect(() => splitSheetMeta({ track: { title: 5 }, cues: CUES })).toThrow("sheet.track.title must be a string");
    expect(() => splitSheetMeta({ track: { title: "x", durationSecs: -305 }, cues: CUES })).toThrow("durationSecs");
    expect(() => splitSheetMeta({ track: { artistName: "Björk" }, cues: CUES })).toThrow("needs sheet.track.title");
    expect(() => splitSheetMeta({ author: 3, cues: CUES })).toThrow("sheet.author must be a string");
  });

  it("notes a different-length cut, and only a clearly different one", () => {
    expect(cueTimingNote(250, 252)).toBeNull(); // the same recording, encoders disagree
    expect(cueTimingNote(600, 615)).toBeNull(); // within 3% of a long track
    expect(cueTimingNote(250, 390)).toBe("timed to a 4:10 version");
    expect(cueTimingNote(65, 300)).toBe("timed to a 1:05 version");
    expect(cueTimingNote(null, 300)).toBeNull();
    expect(cueTimingNote(250, null)).toBeNull();
  });

  it("lists what the sheet records, leaving out what it doesn't know", () => {
    const row = {
      title: "Jóga", artistName: "Björk", albumName: "Homogenic", durationSecs: 305, author: "Claude",
      version: 3, createdAt: 100, updatedAt: 200, sheet: { cues: [{ at: 1, kind: "text" as const, text: "x" }] },
    };
    const date = (s: number) => `t${s}`;
    expect(cueSheetDetails(row, 306, date)).toEqual([
      { label: "Song", value: "Björk — Jóga" },
      { label: "Album", value: "Homogenic" },
      { label: "Timed to", value: "5:05" },
      { label: "Type", value: "Cue cards · 1 cue" },
      { label: "Author", value: "Claude" },
      { label: "Version", value: "3" },
      { label: "Created", value: "t100" },
      { label: "Updated", value: "t200" },
    ]);
    // A different cut playing gets a warning row; an old sheet with no
    // metadata shows only what it has.
    expect(cueSheetDetails(row, 390, date)).toContainEqual({
      label: "This copy", value: "6:30 — the cues may not line up", warn: true,
    });
    const bare = { ...row, artistName: null, albumName: null, durationSecs: null, author: null, version: 1, updatedAt: 100,
      sheet: { mode: "clip" as const, cues: [row.sheet.cues[0], row.sheet.cues[0]] } };
    expect(cueSheetDetails(bare, 390, date).map((d) => `${d.label}: ${d.value}`)).toEqual([
      "Song: Jóga", "Type: Clip · 2 elements", "Author: Not recorded", "Version: 1", "Created: t100",
    ]);
  });

  it("builds the credit line from author and note", () => {
    expect(cueCredit("Claude", null)).toEqual({ text: "Claude", title: "Who wrote this cue sheet" });
    expect(cueCredit("Claude", "timed to a 4:10 version")?.text).toBe("Claude · timed to a 4:10 version");
    expect(cueCredit(null, "timed to a 4:10 version")?.title).toMatch(/different-length version/);
    expect(cueCredit(null, null)).toBeNull();
  });
});

describe("cueImagesToPreload", () => {
  const img = (at: number, url: string, until?: number): Cue => ({ at, until, kind: "image", imageUrl: url });
  const sheet: Cue[] = [
    img(40, "https://x/c.jpg"),
    { at: 1, kind: "text", text: "not an image" },
    img(0, "https://x/a.jpg", 12),
    img(20, "https://x/b.jpg"),
    img(60, "https://x/a.jpg"), // a repeat
    img(70, "http://x/insecure.jpg"),
  ];

  it("lists each https image once, soonest first", () => {
    expect(cueImagesToPreload(sheet, 0)).toEqual(["https://x/a.jpg", "https://x/b.jpg", "https://x/c.jpg"]);
  });

  it("puts what is still to come (or on screen) ahead of what has passed", () => {
    // At 25s: b (20–30) is on screen, c and the a repeat are ahead, a (0–12) has passed.
    expect(cueImagesToPreload(sheet, 25)).toEqual(["https://x/b.jpg", "https://x/c.jpg", "https://x/a.jpg"]);
  });

  it("stops at the cap", () => {
    const many = Array.from({ length: 10 }, (_, i) => img(i * 5, `https://x/${i}.jpg`));
    expect(cueImagesToPreload(many, 0, 3)).toEqual(["https://x/0.jpg", "https://x/1.jpg", "https://x/2.jpg"]);
  });
});
