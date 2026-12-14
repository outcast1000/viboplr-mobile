// Loads the plugins (the bundled Community plugin, or its installed update)
// and runs each in its own worker (src/pluginWorker/, copied from the
// desktop), with the mobile API (api.ts) behind the permission gate.
//
// Only worker-runtime plugins run on mobile: a main-realm plugin would share
// the app's global scope, and every plugin the design targets is a worker one.

import { invoke } from "@tauri-apps/api/core";
import { startWorkerPlugin, type WorkerPluginControl } from "../pluginWorker/host";
import type { PermissionError } from "../pluginWorker/permissions";
import { buildMobileApi, type HostSnapshot } from "./api";
import { events } from "./events";
import { forMobile, type MobileManifest, type PluginManifest } from "./mobileRules";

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
  notify: (message: string, kind: "info" | "error") => void;
}

let loaded: LoadedPlugin[] = [];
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

/** Load and start every plugin, one after another. */
export async function startPlugins(opts: HostOptions): Promise<LoadedPlugin[]> {
  const list = await invoke<ListedPlugin[]>("plugin_list");
  loaded = [];
  for (const p of list) {
    loaded = [...loaded, await start(p, opts)];
    publish();
  }
  return loaded;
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
