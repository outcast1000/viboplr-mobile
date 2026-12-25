// Loads the plugins (the bundled Community plugin, or its installed update)
// and runs each in its own worker (src/pluginWorker/, copied from the
// desktop), with the mobile API (api.ts) behind the permission gate.
//
// Only worker-runtime plugins run on mobile: a main-realm plugin would share
// the app's global scope, and every plugin the design targets is a worker one.

import { invoke } from "@tauri-apps/api/core";
import { startWorkerPlugin, type WorkerPluginControl } from "../pluginWorker/host";
import type { PermissionError } from "../pluginWorker/permissions";
import { onLyricsChanged } from "../utils/lyricsEvents";
import { onCueSheetChanged } from "../utils/cueEvents";
import { buildMobileApi, type HostSnapshot, type NavigateKind } from "./api";
import { events } from "./events";
import { syncInfoTypes } from "./information";
import { forMobile, type MobileManifest, type PluginManifest } from "./mobileRules";
import { declaredAccount, setDeclaration } from "./accounts";

interface ListedPlugin {
  id: string;
  manifest: PluginManifest;
  code: string;
  builtin: boolean;
}

export type PluginStatus =
  | { state: "active"; activateMs: number }
  | { state: "failed"; error: string }
  | { state: "desktop-only" }
  | { state: "not-a-worker-plugin" };

export interface LoadedPlugin {
  id: string;
  name: string;
  version: string;
  builtin: boolean;
  rules: MobileManifest;
  status: PluginStatus;
  control: WorkerPluginControl | null;
}

export interface HostOptions {
  snapshot: () => HostSnapshot;
  notify: (message: string, kind: "info" | "error", action?: { label: string; run: () => void }) => void;
  navigate: (kind: NavigateKind, ref: { name: string; artistName?: string; albumTitle?: string }) => Promise<void>;
}

// The views plugins draw with `ui.setViewData` (a settings panel): the
// latest tree per plugin and view, and who is showing it.
const views = new Map<string, unknown>();
const viewListeners = new Map<string, Set<(data: unknown) => void>>();
const viewKey = (pluginId: string, viewId: string) => `${pluginId}\u0000${viewId}`;

/** Follow one plugin view: called now with what it has (undefined: nothing yet), then on every change. */
export function onPluginView(pluginId: string, viewId: string, fn: (data: unknown) => void): () => void {
  const key = viewKey(pluginId, viewId);
  const set = viewListeners.get(key) ?? new Set();
  set.add(fn);
  viewListeners.set(key, set);
  fn(views.get(key));
  return () => {
    set.delete(fn);
  };
}

function setView(pluginId: string, viewId: string, data: unknown) {
  const key = viewKey(pluginId, viewId);
  views.set(key, data);
  for (const fn of viewListeners.get(key) ?? []) fn(data);
}

// Lyrics that land anywhere (a provider walk, a plugin's save) reach the
// plugins' `lyrics.onChanged`, as on the desktop.
onLyricsChanged((change) => {
  void events.emit("lyricsChanged", change);
});

// A cue sheet a plugin saved or deleted reaches the other plugins'
// `cues.onChanged`, never the one that wrote it (desktop usePlugins.ts).
onCueSheetChanged((change) => {
  void events.callEach("cuesChanged", (id) => id !== change.pluginId, change).then((answers) => {
    for (const a of answers) if (a.error) console.error(`[plugin:${a.pluginId}] cues.onChanged handler failed`, a.error);
  });
});

let loaded: LoadedPlugin[] = [];
let markStarted: () => void = () => {};
let hasStarted = false;
const started = new Promise<void>((resolve) => {
  markStarted = () => {
    hasStarted = true;
    resolve();
  };
});

/** Whether every plugin has had its first start: until then, a plugin with no
 *  handlers may just not have started yet. */
export function pluginsHaveStarted(): boolean {
  return hasStarted;
}

/** Resolves once every plugin has had its first start (whether it started or failed). */
export function pluginsStarted(): Promise<void> {
  return started;
}
const listeners = new Set<(plugins: LoadedPlugin[]) => void>();

function publish() {
  for (const l of listeners) l(loaded);
}

export function onPluginsChanged(fn: (plugins: LoadedPlugin[]) => void): () => void {
  listeners.add(fn);
  fn(loaded);
  return () => listeners.delete(fn);
}

async function start(p: ListedPlugin, opts: HostOptions): Promise<LoadedPlugin> {
  const rules = forMobile(p.manifest);
  const base = {
    id: p.id,
    name: p.manifest.name ?? p.id,
    version: p.manifest.version ?? "",
    builtin: p.builtin,
    rules,
    control: null,
  };
  if (rules.desktopOnly) return { ...base, status: { state: "desktop-only" } };
  if (p.manifest.runtime !== "worker") {
    console.error(`[plugin:${p.id}] not started: mobile runs worker-runtime plugins only`);
    return { ...base, status: { state: "not-a-worker-plugin" } };
  }
  if (rules.deniedPermissions.length || rules.deniedContributes.length) {
    console.info(`[plugin:${p.id}] not available on mobile:`, [...rules.deniedContributes, ...rules.deniedPermissions].join(", "));
  }
  const permissions = p.manifest.permissions ?? [];
  const account = declaredAccount(p.id, rules.manifest);
  setDeclaration(p.id, account);
  const t0 = performance.now();
  try {
    const control = await startWorkerPlugin({
      pluginId: p.id,
      code: p.code,
      permissions,
      api: buildMobileApi({
        pluginId: p.id,
        permissions,
        snapshot: opts.snapshot,
        notify: opts.notify,
        listPlugins: () =>
          loaded.map((l) => ({ id: l.id, name: l.name, version: l.version, enabled: l.status.state === "active" })),
        navigate: opts.navigate,
        setViewData: (viewId, data) => setView(p.id, viewId, data),
        account,
        runAction: (actionId) => {
          events.runAction(p.id, actionId, {}).catch((e) => {
            console.error(`[plugin:${p.id}] action "${actionId}" failed`, e);
            opts.notify(`${base.name}: ${e instanceof Error ? e.message : String(e)}`, "error");
          });
        },
      }),
      onDenied: (e: PermissionError) => console.error(`[plugin:${p.id}] permission denied:`, e.message),
      onWorkerLog: (level, message) => {
        if (level === "error") console.error(`[plugin:${p.id}]`, message);
        else console.info(`[plugin:${p.id}]`, message);
      },
    });
    await control.activate();
    const activateMs = Math.round(performance.now() - t0);
    console.info(`[plugin:${p.id}] activated in ${activateMs} ms`);
    return { ...base, control, status: { state: "active", activateMs } };
  } catch (e) {
    events.drop(p.id);
    console.error(`[plugin:${p.id}] failed to start`, e);
    return { ...base, status: { state: "failed", error: String(e instanceof Error ? e.message : e) } };
  }
}

let lastOptions: HostOptions | null = null;

/** Stop every plugin and start them again (an update was installed). */
export async function restartPlugins(): Promise<LoadedPlugin[]> {
  if (!lastOptions) throw new Error("the plugins haven't started yet");
  await stopPlugins();
  return startPlugins(lastOptions);
}

/** Load and start every plugin, one after another. */
export async function startPlugins(opts: HostOptions): Promise<LoadedPlugin[]> {
  lastOptions = opts;
  try {
    const list = await invoke<ListedPlugin[]>("plugin_list");
    loaded = [];
    for (const p of list) {
      loaded = [...loaded, await start(p, opts)];
      publish();
    }
  } finally {
    // Even when the list can't be read: waiters then find no plugins and say so.
    markStarted();
  }
  await syncLoadedInfoTypes();
  return loaded;
}

export interface PluginMenuEntry {
  pluginId: string;
  pluginName: string;
  itemId: string;
  label: string;
}

/** The running plugins' long-press items for one kind of thing (manifest
 *  `contributes.contextMenuItems`, by `targets`). */
export function pluginMenuItems(target: "track" | "album" | "artist"): PluginMenuEntry[] {
  return loaded
    .filter((l) => l.status.state === "active")
    .flatMap((l) =>
      ((l.rules.manifest.contributes?.contextMenuItems ?? []) as { id: string; label: string; targets?: string[] }[])
        .filter((item) => item.targets?.includes(target))
        .map((item) => ({ pluginId: l.id, pluginName: l.name, itemId: item.id, label: item.label })),
    );
}

/** The store's information types become the running plugins' (a failed or
 *  desktop-only plugin contributes none). */
async function syncLoadedInfoTypes() {
  const running = loaded
    .filter((l) => l.status.state === "active")
    .map((l) => ({
      id: l.id,
      name: l.name,
      informationTypes: ((l.rules.manifest.contributes?.informationTypes ?? []) as never[]),
    }));
  try {
    await syncInfoTypes(running);
  } catch (e) {
    console.error("syncing the plugins' information types failed", e);
  }
}

export async function stopPlugins(): Promise<void> {
  for (const p of loaded) {
    try {
      await p.control?.deactivate();
    } catch (e) {
      console.error(`[plugin:${p.id}] deactivate failed`, e);
    }
    p.control?.terminate();
    events.drop(p.id);
  }
  loaded = [];
  publish();
}
