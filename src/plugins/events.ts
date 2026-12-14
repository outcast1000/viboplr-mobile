// Handlers plugins registered, per plugin, and the app's side of firing them.
// A plugin that stops (deactivated, crashed, updated) loses all of its own.

type AnyFn = (...args: unknown[]) => unknown;

export type PluginEventName =
  | "deepLink"
  | "trackStarted"
  | "trackScrobbled"
  | "likeChanged"
  | "contextChanged"
  | "lyricsChanged"
  | "cuesChanged"
  | "waveformLookup";

interface PluginHandlers {
  events: Map<PluginEventName, Set<AnyFn>>;
  actions: Map<string, AnyFn>;
  menuActions: Map<string, AnyFn>;
  nowPlayingItems: Map<string, unknown>;
  infoFetchers: Map<string, AnyFn>;
  nowPlayingFetchers: Map<string, AnyFn>;
  /** The last scrobble outcome the plugin reported (Settings shows it). */
  scrobbleReport: unknown;
}

const plugins = new Map<string, PluginHandlers>();

function of(pluginId: string): PluginHandlers {
  let p = plugins.get(pluginId);
  if (!p) {
    p = { events: new Map(), actions: new Map(), menuActions: new Map(), nowPlayingItems: new Map(), infoFetchers: new Map(), nowPlayingFetchers: new Map(), scrobbleReport: null };
    plugins.set(pluginId, p);
  }
  return p;
}

/** Call a plugin handler, logging (never throwing) what it does wrong. */
async function call(pluginId: string, what: string, fn: AnyFn, args: unknown[]): Promise<unknown> {
  try {
    return await fn(...args);
  } catch (e) {
    console.error(`[plugin:${pluginId}] ${what} handler failed`, e);
    return undefined;
  }
}

export const events = {
  add(pluginId: string, name: PluginEventName, fn: AnyFn): () => void {
    const set = of(pluginId).events.get(name) ?? new Set<AnyFn>();
    set.add(fn);
    of(pluginId).events.set(name, set);
    return () => {
      set.delete(fn);
    };
  },
  addAction(pluginId: string, actionId: string, fn: AnyFn) {
    of(pluginId).actions.set(actionId, fn);
  },
  addMenuAction(pluginId: string, actionId: string, fn: AnyFn) {
    of(pluginId).menuActions.set(actionId, fn);
  },
  /** A Now Playing info line (shown by the Now Playing surface); returns its unregister. */
  addNowPlayingItem(pluginId: string, itemId: string, descriptor: unknown): () => void {
    of(pluginId).nowPlayingItems.set(itemId, descriptor);
    return () => {
      of(pluginId).nowPlayingItems.delete(itemId);
    };
  },
  addInfoFetcher(pluginId: string, typeId: string, fn: AnyFn) {
    of(pluginId).infoFetchers.set(typeId, fn);
  },
  addNowPlayingFetcher(pluginId: string, itemId: string, fn: AnyFn | null) {
    if (fn) of(pluginId).nowPlayingFetchers.set(itemId, fn);
    else of(pluginId).nowPlayingFetchers.delete(itemId);
  },
  reportScrobble(pluginId: string, report: unknown) {
    of(pluginId).scrobbleReport = report;
  },

  /** Fire an event at every plugin listening; each handler's failure is logged. */
  async emit(name: PluginEventName, ...args: unknown[]): Promise<void> {
    const calls: Promise<unknown>[] = [];
    for (const [pluginId, p] of plugins) {
      for (const fn of p.events.get(name) ?? []) calls.push(call(pluginId, name, fn, args));
    }
    await Promise.all(calls);
  },

  /** Plugins listening for an event (e.g. scrobblers: `trackScrobbled`). */
  listeners(name: PluginEventName): string[] {
    return [...plugins].filter(([, p]) => (p.events.get(name)?.size ?? 0) > 0).map(([id]) => id);
  },

  infoTypes(): { pluginId: string; typeId: string }[] {
    return [...plugins].flatMap(([pluginId, p]) => [...p.infoFetchers.keys()].map((typeId) => ({ pluginId, typeId })));
  },

  /** Forget everything a plugin registered. */
  drop(pluginId: string) {
    plugins.delete(pluginId);
  },
};
