// The bundled plugins keep themselves up to date (CLAUDE.md: Community,
// self-updating from its release feed): a check after the plugins start, then
// daily; a newer, signed release is installed by the core
// (plugin_update.rs) and the plugins restart to run it. Nothing to approve:
// it is the app's own plugin, and the core refuses anything not signed by
// Vibo's plugin key. What happened is said in a notice and in Settings.

import { invoke } from "@tauri-apps/api/core";
import { onPluginsChanged, restartPlugins, type LoadedPlugin } from "./host";

const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

export interface PluginUpdateState {
  busy: boolean;
  /** The last thing that happened, for the plugin's row. */
  line: string | null;
  error: boolean;
}

interface Found {
  id: string;
  current: string;
  version: string;
  changelog: string;
}

const states = new Map<string, PluginUpdateState>();
const listeners = new Set<() => void>();

function set(id: string, s: PluginUpdateState) {
  states.set(id, s);
  for (const fn of listeners) fn();
}

export function pluginUpdateState(id: string): PluginUpdateState {
  return states.get(id) ?? { busy: false, line: null, error: false };
}

export function onPluginUpdates(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

let plugins: LoadedPlugin[] = [];
onPluginsChanged((p) => {
  plugins = p;
});

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Check one plugin and install what is newer. `notify` says the outcome. */
export async function updatePlugin(id: string, notify: (text: string, kind: "info" | "error") => void, manual: boolean): Promise<void> {
  if (pluginUpdateState(id).busy) return;
  const name = plugins.find((p) => p.id === id)?.name ?? id;
  set(id, { busy: true, line: "Checking for an update…", error: false });
  let found: Found | null;
  try {
    found = await invoke<Found | null>("plugin_update_check", { pluginId: id });
  } catch (e) {
    console.error(`[plugin:${id}] update check failed`, e);
    set(id, { busy: false, line: `Couldn't check for an update: ${errText(e)}`, error: true });
    if (manual) notify(`${name}: couldn't check for an update: ${errText(e)}`, "error");
    return;
  }
  if (!found) {
    set(id, { busy: false, line: "Up to date", error: false });
    return;
  }
  set(id, { busy: true, line: `Installing ${found.version}…`, error: false });
  try {
    const version = await invoke<string>("plugin_update_install", { pluginId: id });
    await restartPlugins();
    set(id, { busy: false, line: `Updated to ${version}`, error: false });
    notify(`${name} updated to ${version}`, "info");
  } catch (e) {
    console.error(`[plugin:${id}] update to ${found.version} failed`, e);
    set(id, { busy: false, line: `Update to ${found.version} failed: ${errText(e)}`, error: true });
    notify(`${name}: the update to ${found.version} failed: ${errText(e)}`, "error");
  }
}

/** Every built-in plugin with a feed, now and then daily. Returns the stopper. */
export function keepPluginsUpdated(notify: (text: string, kind: "info" | "error") => void): () => void {
  const run = async () => {
    for (const p of plugins.filter((p) => typeof p.rules.manifest.updateUrl === "string")) {
      await updatePlugin(p.id, notify, false);
    }
  };
  void run();
  const timer = window.setInterval(() => void run(), CHECK_EVERY_MS);
  return () => window.clearInterval(timer);
}
