import { beforeEach, describe, expect, it, vi } from "vitest";

// The core's answers, by command (db/saved_items.rs is tested in Rust).
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  switch (cmd) {
    case "plugin_saved_write":
      return args?.value === '"same"'
        ? null
        : { collection: `${args?.pluginId}/${args?.collection}`, key: args?.key, value: args?.value, changedAt: 10 };
    case "plugin_saved_list":
      return [{ key: "a", value: '{"name":"FIP"}', changedAt: 5 }];
    case "plugin_saved_apply":
      return (args?.items as unknown[]).slice(0, 2);
    default:
      throw new Error(`unexpected ${cmd}`);
  }
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { buildMobileApi } from "../plugins/api";
import { events } from "../plugins/events";

type Tree = Record<string, unknown>;
const at = (tree: Tree, path: string) =>
  path.split(".").reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree) as (...a: unknown[]) => Promise<unknown>;
const api = (pluginId: string) =>
  buildMobileApi({
    pluginId,
    playTracks: async () => {},
    permissions: [],
    snapshot: () => ({ currentTrack: null, isPlaying: false, positionSecs: 0, queue: { tracks: [], index: 0 } }),
    notify: () => {},
    listPlugins: () => [],
    navigate: async () => {},
    setViewData: () => {},
    runAction: () => {},
  }) as Tree;
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("api.saved on mobile", () => {
  beforeEach(() => {
    events.drop("live-radio");
    events.drop("community");
    events.drop("other");
    invoke.mockClear();
  });

  it("a plugin's own items: parsed values, its id on every call", async () => {
    const radio = api("live-radio");
    await expect(at(radio, "saved.list")("favorites")).resolves.toEqual([{ key: "a", value: { name: "FIP" }, changedAt: 5 }]);
    expect(invoke).toHaveBeenCalledWith("plugin_saved_list", { pluginId: "live-radio", collection: "favorites" });
    await expect(at(radio, "saved.put")("favorites", "a", undefined)).rejects.toThrow(/remove/);
  });

  it("a local change reaches the sync providers, never the owner's onChanged", async () => {
    const local = vi.fn();
    const changed = vi.fn();
    at(api("community"), "saved.sync.onLocalChange")(local);
    at(api("live-radio"), "saved.onChanged")("favorites", changed);
    const radio = api("live-radio");
    await at(radio, "saved.put")("favorites", "a", { name: "FIP" });
    await at(radio, "saved.remove")("favorites", "b");
    await at(radio, "saved.put")("favorites", "c", "same"); // nothing changed: nobody is told
    await settle();
    expect(local.mock.calls).toEqual([
      [{ collection: "live-radio/favorites", key: "a", value: { name: "FIP" }, changedAt: 10 }],
      [{ collection: "live-radio/favorites", key: "b", value: null, changedAt: 10 }],
    ]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("an applied change reaches its owner, for that collection only, never the sync providers", async () => {
    const local = vi.fn();
    const favorites = vi.fn();
    const other = vi.fn();
    const stranger = vi.fn();
    at(api("community"), "saved.sync.onLocalChange")(local);
    at(api("live-radio"), "saved.onChanged")("favorites", favorites);
    at(api("live-radio"), "saved.onChanged")("history", other);
    at(api("other"), "saved.onChanged")("favorites", stranger);
    const n = await at(api("community"), "saved.sync.apply")([
      { collection: "live-radio/favorites", key: "a", value: { n: 1 }, changedAt: 7.9 },
      { collection: "live-radio/favorites", key: "b", value: null, changedAt: 8 },
      { collection: "live-radio/favorites", key: "c", value: 3, changedAt: 1 }, // older: the core didn't apply it
    ]);
    await settle();
    expect(n).toBe(2);
    expect(invoke).toHaveBeenCalledWith("plugin_saved_apply", {
      items: [
        { collection: "live-radio/favorites", key: "a", value: '{"n":1}', changedAt: 7 },
        { collection: "live-radio/favorites", key: "b", value: null, changedAt: 8 },
        { collection: "live-radio/favorites", key: "c", value: "3", changedAt: 1 },
      ],
    });
    expect(favorites.mock.calls).toEqual([
      [{ collection: "favorites", changes: [{ key: "a", value: { n: 1 }, changedAt: 7 }, { key: "b", value: null, changedAt: 8 }] }],
    ]);
    expect(other).not.toHaveBeenCalled();
    expect(stranger).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  });
});
