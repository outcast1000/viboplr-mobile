import { describe, expect, it } from "vitest";
import { pluginViewTree, sectionActionPayload } from "../info/InfoTabs";
import { lineEnabled } from "../info/NowPlayingLines";
import { infoTypeRows } from "../plugins/information";
import { scrobbleTrack } from "../plugins/scrobble";
import { rowActions } from "../plugins/view/PluginView";

describe("infoTypeRows", () => {
  it("turns manifest types into store rows, with the desktop's order and priority", () => {
    const rows = infoTypeRows([
      {
        id: "community",
        informationTypes: [
          { id: "lyrics", name: "Lyrics", entity: "track", displayKind: "lyrics", ttl: 7776000, description: "Synced lyrics" },
          { id: "community_track", name: "Community", entity: "track", displayKind: "plugin_view", ttl: 300 },
        ],
      },
    ]);
    expect(rows).toEqual([
      ["lyrics", "Lyrics", "track", "lyrics", "community", 7776000, 200, 150, "Synced lyrics"],
      ["community_track", "Community", "track", "plugin_view", "community", 300, 500, 500, ""],
    ]);
  });

  it("keys a declared provider as <plugin>/<provider>", () => {
    const rows = infoTypeRows([
      { id: "lyrics", informationTypes: [{ id: "lyrics", name: "L", entity: "track", displayKind: "lyrics", ttl: 1, provider: "lrclib" }] },
    ]);
    expect(rows[0][4]).toBe("lyrics/lrclib");
    expect(rows[0][7]).toBe(100);
  });
});

describe("plugin_view sections", () => {
  it("reads the tree from the value or its view", () => {
    const tree = { type: "text", content: "hi" };
    expect(pluginViewTree(tree)).toEqual(tree);
    expect(pluginViewTree({ view: tree })).toEqual(tree);
    expect(pluginViewTree({})).toBeUndefined();
    expect(pluginViewTree(null)).toBeUndefined();
  });

  it("adds the page's entity to an action's payload", () => {
    const entity = { kind: "album" as const, name: "Blue", id: 3, artistName: "Joni Mitchell" };
    expect(sectionActionPayload({ itemId: "x" }, entity)).toEqual({
      itemId: "x",
      entity: { kind: "album", name: "Blue", artistName: "Joni Mitchell", albumTitle: null },
    });
    expect(sectionActionPayload("v", entity).value).toBe("v");
  });
});

describe("rowActions", () => {
  const declared = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("keeps the declared order, narrowed to the row's own", () => {
    expect(rowActions(declared, ["c", "a"]).map((a) => a.id)).toEqual(["a", "c"]);
    expect(rowActions(declared, undefined)).toBe(declared);
    expect(rowActions(undefined, ["a"])).toEqual([]);
  });
});

describe("Now Playing lines", () => {
  it("follow the user's choice, else the plugin's default", () => {
    expect(lineEnabled({ key: "community:shared", defaultEnabled: false }, {})).toBe(false);
    expect(lineEnabled({ key: "community:shared", defaultEnabled: false }, { "community:shared": true })).toBe(true);
    expect(lineEnabled({ key: "x:y", defaultEnabled: true }, { "x:y": false })).toBe(false);
  });
});

describe("scrobbleTrack", () => {
  it("hands a play over as the desktop's QueueTrack, with when it started", () => {
    expect(
      scrobbleTrack({ id: "j1", trackId: 7, title: "Song", artist: "Band", album: null, durationSecs: 200, startedAt: 1700000000, isVideo: false }),
    ).toEqual({ title: "Song", artist_name: "Band", album_title: null, duration_secs: 200, played_at: 1700000000, id: 7 });
  });
});
