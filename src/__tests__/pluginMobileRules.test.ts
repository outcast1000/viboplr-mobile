import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => "the-key") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { PERMISSION_TABLE } from "../pluginWorker/permissions";
import { buildMobileApi, classifyPaths } from "../plugins/api";
import { forMobile, isDeniedPath, isDeniedPermission, NOT_YET_ON_MOBILE, UNSUPPORTED_ON_MOBILE } from "../plugins/mobileRules";

type Tree = Record<string, unknown>;
const at = (tree: Tree, path: string) =>
  path.split(".").reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree) as (...a: unknown[]) => unknown;

const playTracks = vi.fn(async () => {});
const api = (pluginId = "t") =>
  buildMobileApi({
    pluginId,
    playTracks,
    permissions: [],
    snapshot: () => ({ currentTrack: null, isPlaying: false, positionSecs: 0, queue: { tracks: [], index: 0 } }),
    notify: () => {},
    listPlugins: () => [],
    navigate: async () => {},
    setViewData: () => {},
    runAction: () => {},
  }) as Tree;

describe("mobile plugin rules", () => {
  it("serves every path of the API: nothing is undefined", () => {
    const tree = api();
    for (const path of Object.keys(PERMISSION_TABLE)) expect(typeof at(tree, path), path).toBe("function");
  });

  it("denies the owner's list loudly, naming what was denied", async () => {
    const tree = api();
    for (const path of ["playback.playTrack", "playback.playTracks", "search.onQuery", "downloads.onResolveByUri", "system.programs.run", "assistant.registerTool", "network.openBrowseWindow", "collections.trashPath", "search.registerProvider"]) {
      await expect(at(tree, path)()).rejects.toMatchObject({ code: UNSUPPORTED_ON_MOBILE, message: expect.stringContaining(path) });
    }
  });

  it("a denied sync getter throws, so the bridge hands the plugin the error", () => {
    expect(() => at(api(), "search.listProviders")()).toThrow(UNSUPPORTED_ON_MOBILE);
  });

  it("a path mobile will serve but doesn't yet says so, never an empty answer", async () => {
    const { notYet } = classifyPaths();
    expect(notYet.length).toBeGreaterThan(0);
    await expect(at(api(), notYet[0])()).rejects.toMatchObject({ code: NOT_YET_ON_MOBILE });
  });

  it("serves cue sheets and waveform lookups, and denies sharing waveforms", () => {
    const { implemented, denied } = classifyPaths();
    for (const path of ["cues.get", "cues.list", "cues.set", "cues.delete", "cues.onChanged", "waveforms.onLookup"]) {
      expect(implemented).toContain(path);
    }
    expect(denied).toContain("waveforms.onShare");
  });

  it("serves saved items to every plugin, and saved:sync isn't denied", () => {
    const { implemented } = classifyPaths();
    for (const path of Object.keys(PERMISSION_TABLE).filter((p) => p.startsWith("saved."))) {
      expect(implemented).toContain(path);
      expect(isDeniedPath(path)).toBe(false);
    }
    expect(implemented).toEqual(expect.arrayContaining(["saved.list", "saved.put", "saved.remove", "saved.onChanged", "saved.sync.listAll", "saved.sync.apply", "saved.sync.onLocalChange"]));
    expect(isDeniedPermission("saved:sync")).toBe(false);
    expect(isDeniedPermission("saved:sync", "community")).toBe(false);
  });

  it("drops denied contributions and lists denied permissions", () => {
    const m = forMobile({
      id: "x",
      permissions: ["network:a.com", "programs:run", "exec:ffmpeg", "env:HOME", "lyrics:write", "lyrics:files", "browse:x.com"],
      contributes: { informationTypes: [], searchProviders: [], assistant: {} },
    });
    expect(Object.keys(m.manifest.contributes ?? {})).toEqual(["informationTypes"]);
    expect(m.deniedContributes).toEqual(["searchProviders", "assistant"]);
    expect(m.deniedPermissions).toEqual(["programs:run", "exec:ffmpeg", "env:HOME", "lyrics:files", "browse:x.com"]);
    expect(m.desktopOnly).toBe(false);
    expect(isDeniedPermission("lyrics:write")).toBe(false);
  });

  it("a plugin with nothing left is desktop only", () => {
    expect(forMobile({ id: "y", contributes: { streamResolvers: [] } }).desktopOnly).toBe(true);
  });

  it("env.get answers the two Last.fm names only", async () => {
    const tree = api();
    await expect(at(tree, "env.get")("LASTFM_API_KEY")).resolves.toBe("the-key");
    await expect(at(tree, "env.get")("LASTFM_API_SECRET")).resolves.toBe("the-key");
    await expect(at(tree, "env.get")("HOME")).rejects.toMatchObject({ code: UNSUPPORTED_ON_MOBILE, message: expect.stringContaining("HOME") });
    expect(isDeniedPermission("env:LASTFM_API_KEY")).toBe(false);
    expect(isDeniedPermission("env:LASTFM_API_SECRET")).toBe(false);
    expect(isDeniedPermission("env:PATH")).toBe(true);
  });

  it("leaves Last.fm's queue-only long-press items off the menu", () => {
    const m = forMobile({
      id: "lastfm",
      contributes: { contextMenuItems: [{ id: "play-full-album" }, { id: "lastfm-radio" }, { id: "other" }] },
    });
    expect(m.manifest.contributes?.contextMenuItems).toEqual([{ id: "other" }]);
    const none = forMobile({ id: "lastfm", contributes: { contextMenuItems: [{ id: "lastfm-radio" }], informationTypes: [] } });
    expect(none.manifest.contributes?.contextMenuItems).toBeUndefined();
    expect(none.deniedContributes).toEqual(["contextMenuItems"]);
  });
});

describe("the bundled plugins on mobile", () => {
  it("Live Radio alone may play, search and have a screen of its own", async () => {
    const m = forMobile(bundled("live-radio"));
    expect(m.deniedPermissions).toEqual([]);
    expect(m.deniedContributes).toEqual([]);
    const tree = api("live-radio");
    await at(tree, "playback.playTracks")([{ title: "FM" }], 0);
    expect(playTracks).toHaveBeenCalledWith([{ title: "FM" }], 0);
    // The rest of playback:control stays denied, for it too.
    for (const path of ["playback.insertTracks", "playback.playWithBackfill", "playback.onAutoContinue", "playback.onStreamResolve"]) {
      await expect(at(tree, path)()).rejects.toMatchObject({ code: UNSUPPORTED_ON_MOBILE });
    }
    expect(forMobile({ ...bundled("live-radio"), id: "other" }).deniedPermissions).toEqual(["playback:control"]);
  });

  const bundled = (id: string) =>
    JSON.parse(readFileSync(new URL(`../../src-tauri/bundled-plugins/${id}/manifest.json`, import.meta.url), "utf8"));

  it("Lyrics needs nothing mobile denies", () => {
    const m = forMobile(bundled("lyrics"));
    expect(m.deniedPermissions).toEqual([]);
    expect(m.deniedContributes).toEqual(["assistant"]);
    expect(m.manifest.contributes?.informationTypes).toHaveLength(2);
  });

  it("Last.fm keeps its information, scrobbling and settings; loses only queue control, search and the assistant", () => {
    const m = forMobile(bundled("lastfm"));
    expect(m.deniedPermissions).toEqual(["playback:control"]);
    expect([...m.deniedContributes].sort()).toEqual(["assistant", "autoContinue", "contextMenuItems", "searchProviders"]);
    expect(Object.keys(m.manifest.contributes ?? {})).toEqual(expect.arrayContaining(["informationTypes", "eventHooks", "settingsPanel"]));
    expect(m.desktopOnly).toBe(false);
  });
});
