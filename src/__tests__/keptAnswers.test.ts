// The plugins' kept answers (#12, part 1): what's drawn on a screen's first
// frame, and when a newer answer may change it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { isFresh } from "../plugins/answers";
import { answerKey, LINE_FRESH_MS, mergeLines, type NowPlayingLine } from "../info/NowPlayingLines";
import { cardAfterAsk, keptContinue, preloadContinue, refreshContinue, type Found } from "../home/continue";
import { events } from "../plugins/events";
import { fetchInfoThroughChain } from "../utils/infoFetchChain";
import type { InfoEntity } from "../types/informationTypes";

function line(key: string, priority: number): NowPlayingLine {
  const [pluginId, itemId] = key.split(":");
  return { key, pluginId, itemId, label: itemId, priority, defaultEnabled: true };
}

function found(deviceId: string): Found {
  return {
    session: { deviceId, deviceName: deviceId, index: 0, entries: [{ title: "Song" }] } as Found["session"],
    plan: null,
  };
}

beforeEach(() => invoke.mockReset());

describe("Now Playing lines kept from last run", () => {
  const plays = line("lastfm:plays", 100);
  const shared = line("community:shared", 200);
  const gone = line("old:gone", 50);

  it("draws last run's lines while the plugins start, then only those registered", () => {
    // Nothing registered yet: last run's lines, by priority, hold the space.
    expect(mergeLines([], [shared, plays], false).map((l) => l.key)).toEqual(["lastfm:plays", "community:shared"]);
    // One plugin is up: its lines, plus the others still expected.
    expect(mergeLines([shared], [plays, shared], false).map((l) => l.key)).toEqual(["lastfm:plays", "community:shared"]);
    // Every plugin has started: a line nobody registered is gone.
    expect(mergeLines([shared], [gone, plays, shared], true).map((l) => l.key)).toEqual(["community:shared"]);
  });

  it("keeps an answer per line and song", () => {
    expect(answerKey("lastfm:plays", "Artist\u0000Song")).toBe("lastfm:plays\u0000Artist\u0000Song");
    expect(answerKey("lastfm:plays", "A\u0000B")).not.toBe(answerKey("lastfm:plays", "A\u0000C"));
  });

  it("asks again only once an answer is older than the line's freshness", () => {
    const now = 1_000_000_000_000;
    expect(isFresh(now / 1000 - 60, LINE_FRESH_MS, now)).toBe(true);
    expect(isFresh(now / 1000 - LINE_FRESH_MS / 1000, LINE_FRESH_MS, now)).toBe(false);
  });
});

describe("the Continue card after an ask", () => {
  it("changes a card on screen in place, and keeps it when the answer is none", () => {
    const old = found("mac");
    const next = found("pc");
    expect(cardAfterAsk(old, next)).toBe(next);
    expect(cardAfterAsk(old, null)).toBe(old);
    expect(cardAfterAsk(old, undefined)).toBe(old);
  });

  it("never puts a card above a Home already drawn without one", () => {
    expect(cardAfterAsk(null, found("pc"))).toBeNull();
  });
});

describe("an info refresh that fails", () => {
  const artist: InfoEntity = { kind: "artist", name: "Mogwai", id: 1 };
  const providers: [string, number][] = [["lastfm", 11]];

  function backend(kept: [number, string, string, string, number][]) {
    const upserts: Record<string, unknown>[] = [];
    invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "info_get_values_for_entity") return kept;
      if (cmd === "info_upsert_value") upserts.push(args ?? {});
      return null;
    });
    return upserts;
  }

  const walk = (result: { status: "error" | "not_found" }) =>
    fetchInfoThroughChain({
      typeId: "artist_bio",
      providers,
      entity: artist,
      entityKey: "artist:Mogwai",
      invokeInfoFetch: async () => result,
    });

  it("leaves a kept answer alone", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const upserts = backend([[11, "artist_bio", '{"summary":"kept"}', "ok", 1]]);
    const { result } = await walk({ status: "error" });
    expect(result.status).toBe("error");
    expect(upserts).toEqual([]);
    log.mockRestore();
  });

  it("is recorded when nothing was kept, and a miss still replaces a kept answer", async () => {
    let upserts = backend([]);
    await walk({ status: "error" });
    expect(upserts.map((u) => u.status)).toEqual(["error"]);

    upserts = backend([[11, "artist_bio", '{"summary":"kept"}', "ok", 1]]);
    await walk({ status: "not_found" });
    expect(upserts.map((u) => u.status)).toEqual(["not_found"]);
  });
});

describe("asking for the session to continue", () => {
  const session = (deviceId: string, updatedAt: number) => ({
    deviceId,
    deviceName: deviceId,
    index: 0,
    updatedAt,
    entries: [{ title: "Song" }],
  });

  it("forgets the kept session on an answer of none, keeps store and memory in step, and drops an overtaken answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
    let readKept: (rows: unknown) => void = () => {};
    let matchFails = false;
    invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === "plugin_answers_get") return new Promise((r) => (readKept = r));
      if (cmd === "continue_match") return matchFails ? Promise.reject(new Error("db busy")) : Promise.resolve([]);
      return Promise.resolve(null);
    });
    const did = (cmd: string) => calls.filter((c) => c.cmd === cmd);

    // The plugin says "none" before the kept session (A) has been read.
    const preload = preloadContinue();
    let off = events.setContinuityFetcher("community", () => null);
    expect(await refreshContinue()).toBeNull();
    expect(did("plugin_answers_delete")).toHaveLength(1);
    readKept([{ key: "session", value: session("mac", 1), fetchedAt: 1 }]);
    expect(await preload).toBeNull(); // A doesn't come back
    off();

    // Matching fails: nothing is kept, in memory or in the store.
    matchFails = true;
    off = events.setContinuityFetcher("community", () => session("pc", 2));
    await expect(refreshContinue()).rejects.toThrow("db busy");
    expect(did("plugin_answers_put")).toHaveLength(0);
    expect(keptContinue()).toBeNull();
    off();

    // Two asks: the older one's answer lands last and is dropped.
    matchFails = false;
    let answerOld: (v: unknown) => void = () => {};
    let n = 0;
    off = events.setContinuityFetcher("community", () => (n++ === 0 ? new Promise((r) => (answerOld = r)) : session("new", 4)));
    const older = refreshContinue();
    const newer = await refreshContinue();
    answerOld(session("old", 3));
    await older;
    expect(newer?.session.deviceId).toBe("new");
    expect(keptContinue()?.session.deviceId).toBe("new");
    expect(did("plugin_answers_put").map((c) => (c.args?.value as { deviceId: string }).deviceId)).toEqual(["new"]);
    off();
    log.mockRestore();
  });
});
