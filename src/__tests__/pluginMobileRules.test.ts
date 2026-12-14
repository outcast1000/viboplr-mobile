import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { PERMISSION_TABLE } from "../pluginWorker/permissions";
import { buildMobileApi, classifyPaths } from "../plugins/api";
import { forMobile, isDeniedPermission, NOT_YET_ON_MOBILE, UNSUPPORTED_ON_MOBILE } from "../plugins/mobileRules";

type Tree = Record<string, unknown>;
const at = (tree: Tree, path: string) =>
  path.split(".").reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree) as (...a: unknown[]) => unknown;

const api = () =>
  buildMobileApi({
    pluginId: "t",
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
    for (const path of ["playback.playTrack", "downloads.onResolveByUri", "system.programs.run", "env.get", "assistant.registerTool", "network.openBrowseWindow", "collections.trashPath", "search.registerProvider"]) {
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
});
