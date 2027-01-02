import { describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { airGenres, airMenuItems, airPage, airSearchList, airStation, creditedArtist, describe as describeStation, describeMatch, filterAir, filterWords, tagKey, type AirEntry, formatAgo, formatListeners, formatOffline, formatWhen, nothingFound, noteLine, sameStation, songQueryOk, stationOfEntry, subtitle, type SongMatch, type Station, websiteOf, wholeArtist } from "../liveRadio/api";
import { cleanStreamTitle, onAir, parseStreamSong, readStreamTitle } from "../utils/liveStream";
import type { QueueEntry } from "../queue/types";
import streamSongs from "../../src-tauri/tests/fixtures/stream-songs.json";

const entry = (over: Partial<QueueEntry>): QueueEntry => ({
  key: "e1", trackId: 0, title: "Example FM", artist: null, album: null, durationSecs: null, live: true, imageUrl: null, ...over,
});

describe("stream titles", () => {
  it("reads Artist - Title, and nothing out of the station's own name or a break", () => {
    expect(parseStreamSong("Air – La femme d'argent")).toEqual({ artistName: "Air", title: "La femme d'argent" });
    expect(parseStreamSong("Groove Salad - SomaFM", "SomaFM")).toBeNull();
    expect(parseStreamSong("Advert - Something")).toBeNull();
    expect(cleanStreamTitle(" - ", "FM", [])).toBeNull();
    expect(cleanStreamTitle("example fm", "Example FM", [])).toBeNull();
  });

  // The core reads the same titles (narration.rs), pinned by the same fixture.
  it.each(streamSongs)("reads $title on $station", ({ title, station, artist, song }) => {
    expect(parseStreamSong(title, station)).toEqual(song ? { artistName: artist, title: song } : null);
  });

  it("a station shows the song on the air, and is never itself the song", () => {
    expect(onAir(entry({}), "Air - Run")).toMatchObject({ title: "Run", subtitle: "Air · Example FM", song: { title: "Run", artist: "Air" } });
    expect(onAir(entry({}), "The Morning Show")).toEqual({ title: "The Morning Show", subtitle: "Example FM", song: null });
    expect(onAir(entry({}), null)).toEqual({ title: "Example FM", subtitle: "Live radio", song: null });
    expect(onAir(entry({ live: false, title: "Run", artist: "Air", album: "Talkie" }), null)).toMatchObject({ subtitle: "Air · Talkie", song: { title: "Run" } });
  });

  it("the radio service's word on a title goes before its looks", () => {
    const slogan = "Best Hits - All Day";
    expect(onAir(entry({}), slogan, { kind: "not-song" })).toEqual({ title: slogan, subtitle: "Example FM", song: null });
    // A song in a shape the app can't read.
    expect(onAir(entry({}), "Air ~ Run", { kind: "song", artist: "Air", title: "Run" })).toEqual({
      title: "Run", subtitle: "Air · Example FM", song: { title: "Run", artist: "Air", album: null, durationSecs: null },
    });
    // Until the answer, and without one, as before.
    for (const kind of ["waiting", "local"] as const) {
      expect(onAir(entry({}), slogan, { kind })).toEqual(onAir(entry({}), slogan));
      expect(onAir(entry({}), slogan, { kind }).song).toMatchObject({ artist: "Best Hits" });
    }
    // Plugins are told the same.
    expect(readStreamTitle(slogan, "Example FM", { kind: "not-song" })).toEqual({ text: slogan, song: null });
    expect(readStreamTitle("Example FM", "Example FM", { kind: "not-song" })).toEqual({ text: null, song: null });
  });
});

describe("Discover finding nothing", () => {
  const none = { query: "", genre: "", country: "", state: "", language: "", minBitrate: 0, order: "clickcount", similarTags: [] };

  it("names the filters only when one is set", () => {
    expect(nothingFound({ ...none, query: "fip" })).toBe("No station is called that. Try another name.");
    expect(nothingFound({ ...none, query: "fip", minBitrate: 320 })).toBe("No station called that matches your filters. Try others, or clear them.");
    expect(nothingFound({ ...none, country: "IE", state: "Cork" })).toBe("No station matches your filters. Try others, or clear them.");
    expect(nothingFound({ ...none, similarTags: ["jazz"] })).toBe("No other stations share these tags.");
    expect(nothingFound({ ...none, similarTags: ["jazz"], country: "IE" })).toBe("No other stations share these tags and match your filters.");
  });

  it("says that many stations don't name their language", () => {
    expect(nothingFound({ ...none, language: "irish" })).toMatch(/try a country instead\.$/);
    expect(nothingFound({ ...none, language: "irish", country: "IE" })).toMatch(/try without it\.$/);
  });
});

describe("what a station's row says", () => {
  const now = new Date(2026, 11, 24, 18, 0).getTime();
  const fip: Station = {
    id: "u1", uuid: "u1", name: "FIP", url: "https://icecast.fip/fip.mp3", image: null, country: "France",
    tags: ["jazz", "eclectic"], codec: "AAC", bitrate: 192, listenersToday: 2140,
  };

  it("says where a station is from, what it plays, its quality and today's listeners", () => {
    expect(describeStation(fip, now)).toBe("France · jazz, eclectic · AAC 192 kbps · 2.1k listeners today");
    expect(describeStation({ ...fip, offline: true, workedAt: new Date(2026, 11, 24, 14, 20).getTime() }, now)).toBe(
      "Offline since 14:20 · France · jazz, eclectic · AAC 192 kbps",
    );
    expect(describeStation({ id: "x", uuid: null, name: "Mine", url: "https://x", image: null, country: null, tags: [], codec: null, bitrate: null }, now)).toBe("Your station");
  });

  it("counts listeners and offline days as the plugin did", () => {
    expect([1, 940, 2140, 12400, 2_350_000].map(formatListeners)).toEqual([
      "1 listener today", "940 listeners today", "2.1k listeners today", "12k listeners today", "2.3M listeners today",
    ]);
    expect(formatListeners(0)).toBeNull();
    expect(formatOffline(new Date(2026, 11, 23, 9, 0).getTime(), now)).toBe("Offline since yesterday");
    expect(formatOffline(new Date(2026, 11, 19, 9, 0).getTime(), now)).toBe("Offline for 5 days");
    expect(formatOffline(null, now)).toBe("Offline");
  });

  it("leads with what it plays: a song search's match, else what is on air", () => {
    const onAirSong = { artist: "Air", title: "Run", at: now };
    expect(subtitle(fip, onAirSong, now)).toBe("On air: Air \u2013 Run · France · jazz, eclectic · AAC 192 kbps · 2.1k listeners today");
    const matched = { ...fip, match: { artist: "ABBA", title: "Waterloo", at: now - 12 * 60000, onAir: false, plays: 2 } };
    expect(subtitle(matched, onAirSong, now)).toMatch(/^Played 12 min ago: ABBA \u2013 Waterloo · 2× this week · France/);
    expect(describeMatch({ artist: "A", title: "T", at: null, onAir: true, plays: 0 }, now)).toBe("On air now: A \u2013 T");
    expect([now - 30000, now - 3 * 3600000, now - 26 * 3600000, now - 4 * 86400000].map((t) => formatAgo(t, now))).toEqual([
      "just now", "3 h ago", "yesterday", "4 days ago",
    ]);
  });

  it("has the user's note, on one line, after what it plays", () => {
    expect(noteLine("Jazz mornings\n\nads at :30")).toBe("Jazz mornings \u2014 ads at :30");
    expect(noteLine(undefined)).toBe("");
    const onAirSong = { artist: "Air", title: "Run", at: now };
    expect(subtitle(fip, onAirSong, now, "Best\nbefore 10")).toMatch(/^On air: Air \u2013 Run · Best \u2014 before 10 · France/);
    expect(subtitle(fip, null, now, "Best")).toMatch(/^Best · France/);
    const own: Station = { id: "x", uuid: null, name: "Mine", url: "https://x", image: null, country: null, tags: [], codec: null, bitrate: null };
    expect(subtitle(own, null, now, "Best")).toBe("Best");
    expect(subtitle(own, null, now)).toBe("Your station");
  });

  it("tells when a song was heard", () => {
    expect(formatWhen(new Date(2026, 11, 24, 9, 5).getTime(), now)).toBe("09:05");
    expect(formatWhen(new Date(2026, 11, 23, 23, 59).getTime(), now)).toBe("Yesterday 23:59");
    expect(formatWhen(new Date(2026, 10, 2, 7, 0).getTime(), now)).toBe("2026-11-02 07:00");
  });

  it("knows a station by its id or any address it had", () => {
    const moved = { ...fip, url: "https://new", formerUrls: ["https://icecast.fip/fip.mp3"] };
    expect(sameStation(moved, { ...fip, id: "other" })).toBe(true);
    expect(sameStation(fip, { ...fip, id: "other", url: "https://else" })).toBe(false);
    expect(stationOfEntry(entry({ stationUrl: "https://fm.example/live", imageUrl: "https://fm.example/a.png" }))).toMatchObject({
      id: "https://fm.example/live", name: "Example FM", image: "https://fm.example/a.png",
    });
    expect(stationOfEntry(entry({ live: false }))).toBeNull();
  });

  it("offers a website only when a browser can open it", () => {
    expect(websiteOf({ homepage: " https://www.fip.fr/ " })).toBe("https://www.fip.fr/");
    expect(websiteOf({ homepage: "HTTP://Fip.fr/Jazz" })).toBe("http://Fip.fr/Jazz");
    for (const homepage of [undefined, null, "", "www.fip.fr", "https://", "https:///x", "javascript:alert(1)", "intent://x", "file:///etc/hosts"]) {
      expect(websiteOf({ homepage })).toBeNull();
    }
    expect(websiteOf({ homepage: 7 as unknown as string })).toBeNull();
  });

  it("searches by song only with two letters or more", () => {
    expect(songQueryOk("ab")).toBe(true);
    expect(songQueryOk("Μά")).toBe(true);
    expect(songQueryOk(" a - ")).toBe(false);
  });
});

// The plugin's cases (test/plugin.test.js, firstCreditedArtist and artistOfTarget).
describe("the artist of Radios playing this artist (#28)", () => {
  it.each([
    ["Radiohead", "Radiohead"],
    ["  Goat, MC Yallah ", "Goat"],
    ["Daft Punk feat. Pharrell Williams", "Daft Punk"],
    ["Jay-Z ft Kanye West", "Jay-Z"],
    ["Calvin Harris & Dua Lipa", "Calvin Harris"],
    ["Skrillex x Diplo", "Skrillex"],
    ["Pet Shop Boys with Dusty Springfield", "Pet Shop Boys"],
    ["Ana / Bo; Cy", "Ana"],
    ["Simon and Garfunkel", "Simon and Garfunkel"],
    ["Hall + Oates", "Hall + Oates"],
    ["Xxyxx", "Xxyxx"],
    ["X, Clean Bandit", "Clean Bandit"],
    ["X & Y", "X & Y"],
    ["Beyonc\u00e9 feat. Jay-Z", "Beyonc\u00e9"],
  ])("takes the first artist long enough to search: %s", (credit, artist) => {
    expect(creditedArtist(credit)).toBe(artist);
  });

  it("is none when no artist is worth searching", () => {
    for (const credit of [null, undefined, "", "!", "X & !"]) expect(creditedArtist(credit)).toBeNull();
    expect(wholeArtist(" ! ")).toBeNull();
    expect(airMenuItems(null)).toEqual([]);
  });

  it("keeps an artist's own name whole", () => {
    for (const name of ["Miles Davis", "AC/DC", "Earth, Wind & Fire"]) expect(wholeArtist(name)).toBe(name);
  });

  it("opens On air searching the artist", () => {
    expect(airPage("Goat")).toEqual({ kind: "radio", tab: "onair", query: "Goat" });
  });
});

describe("Live radio shelves kept for Home's first frame (#9)", () => {
  it("reads the core's kept shelves once", async () => {
    const { preloadLiveRadioShelves } = await import("../liveRadio/LiveRadio");
    invoke.mockReset();
    invoke.mockResolvedValueOnce({ favorites: [], suggested: [] });
    await preloadLiveRadioShelves();
    await preloadLiveRadioShelves();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("live_radio_shelves_kept");
  });
});

describe("on air", () => {
  const now = new Date(2026, 11, 24, 18, 0).getTime();
  const row = (n: number, artist: string, title: string, keys: string[]): AirEntry => ({
    station: { id: `uuid-${n}`, uuid: `uuid-${n}`, name: `Station ${n}`, url: `https://s.example/${n}`, image: null, country: "Greece", tags: keys.slice(0, 3), codec: null, bitrate: null },
    song: { artist, title, at: now - 60000 },
    since: now - n * 60000,
    rank: n,
    keys,
    countryCode: "GR",
  });
  // The plugin's fixture (test/plugin.test.js, AIR), in the core's answer order.
  const rows = [row(3, "Daft Punk", "One More Time", ["electronic", "house"]), row(1, "Beyoncé", "Halo", ["pop", "classic rock"]), row(2, "Miles Davis", "So What", ["jazz", "funk"])];
  const ids = (list: AirEntry[]) => list.map((e) => e.station.id);

  it("filters by every word, in the artist, the title or the station, accents ignored", () => {
    expect(ids(filterAir(rows, "beyonce", "", "recent"))).toEqual(["uuid-1"]);
    expect(ids(filterAir(rows, "so what", "", "recent"))).toEqual(["uuid-2"]);
    expect(ids(filterAir(rows, "station 2", "", "recent"))).toEqual(["uuid-2"]);
    expect(ids(filterAir(rows, "daft halo", "", "recent"))).toEqual([]);
    expect(filterWords(" Daft-Punk! ")).toEqual(["daft", "punk"]);
  });

  it("takes a kind of a genre, and sorts by rank or name", () => {
    expect(ids(filterAir(rows, "", "rock", "recent"))).toEqual(["uuid-1"]);
    expect(ids(filterAir(rows, "", "", "recent"))).toEqual(["uuid-3", "uuid-1", "uuid-2"]);
    expect(ids(filterAir(rows, "", "", "popular"))).toEqual(["uuid-1", "uuid-2", "uuid-3"]);
    expect(ids(filterAir(rows, "", "", "name"))).toEqual(["uuid-1", "uuid-2", "uuid-3"]);
    expect(airGenres(rows).map((g) => g.label).slice(0, 3)).toEqual(["Classic rock (1)", "Electronic (1)", "Funk (1)"]);
    expect(tagKey(" Hip-Hop ")).toBe("hip hop");
  });

  it("a row says what it is on and when that started", () => {
    const s = airStation(rows[0]);
    expect(describeMatch(s.match!, now)).toBe("On air now: Daft Punk \u2013 One More Time, started 3 min ago");
    // A song search's "on air" has no start time to say.
    expect(describeMatch({ ...s.match!, started: undefined }, now)).toBe("On air now: Daft Punk \u2013 One More Time");
    expect(describeMatch({ ...s.match!, plays: 3 }, now)).toBe("On air now: Daft Punk \u2013 One More Time, started 3 min ago \u00b7 3\u00d7 this week");
  });

  it("a station that played the song earlier says what it is on now", () => {
    const m = { artist: "ABBA", title: "SOS", at: now - 2 * 3600000, onAir: false, plays: 1, now: { artist: "Blur", title: "Song 2", at: now } };
    expect(describeMatch(m, now)).toBe("Played 2 h ago: ABBA \u2013 SOS \u00b7 now: Blur \u2013 Song 2");
  });

  describe("a song search's one list", () => {
    const found = (n: number, onAir: boolean, over: Partial<SongMatch> = {}): Station => ({
      ...rows[0].station, id: `uuid-${n}`, uuid: `uuid-${n}`,
      match: { artist: "Daft Punk", title: "Da Funk", at: now - 120000, onAir, plays: 4, ...over },
    });
    const uuids = (l: Station[]) => l.map((s) => s.uuid);
    const hits = filterAir(rows, "daft", "", "recent");

    it("has the loaded stations first, then others on air, then earlier plays, each once", () => {
      const list = airSearchList(hits, [found(8, true), found(3, true), found(9, false), found(9, false), found(7, false)], "");
      expect(uuids(list.now)).toEqual(["uuid-3", "uuid-8"]);
      expect(uuids(list.earlier)).toEqual(["uuid-9", "uuid-7"]);
      // The loaded row keeps its song and start, and gains the plays.
      expect(list.now[0].match).toMatchObject({ title: "One More Time", started: true, plays: 4 });
      // One whose earlier play was found counts nothing for the song on now.
      expect(airSearchList(hits, [found(3, false)], "")).toMatchObject({ now: [{ uuid: "uuid-3", match: { plays: 0 } }], earlier: [] });
    });

    it("narrows both halves by genre, by all of a station's tags", () => {
      const keys = ["pop", "hits", "80s", "classic rock"];
      const answer = [found(8, true, { keys }), found(7, true, { keys: ["jazz"] }), found(9, false, { keys }), found(6, false)];
      const list = airSearchList(filterAir(rows, "daft", "rock", "recent"), answer, "rock");
      expect(uuids(list.now)).toEqual(["uuid-8"]);
      expect(uuids(list.earlier)).toEqual(["uuid-9"]);
    });
  });
});
