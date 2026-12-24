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
  | "waveformLookup"
  | "streamTitle"
  /** `saved.onChanged`: another device's changes, applied, for the owner only. */
  | "savedChanged"
  /** `saved.sync.onLocalChange`: this device's changes, for the sync providers. */
  | "savedLocalChange";

interface PluginHandlers {
  events: Map<PluginEventName, Set<AnyFn>>;
  actions: Map<string, AnyFn>;
  menuActions: Map<string, AnyFn>;
  nowPlayingItems: Map<string, unknown>;
  infoFetchers: Map<string, AnyFn>;
  /** `imageProviders.onFetch` handlers, by `<entity>:<provider>`, in registration order. */
  imageFetchers: Map<string, AnyFn>;
  nowPlayingFetchers: Map<string, AnyFn>;
  /** `home.onFetchShelf` handlers, by shelf id. */
  shelfFetchers: Map<string, AnyFn>;
  /** `search.onQuery` handlers, by provider id. */
  searchers: Map<string, AnyFn>;
  /** `continuity.onFetch`: hands Home a session another device left. */
  continuityFetcher: AnyFn | null;
  /** The last scrobble outcome the plugin reported (Settings shows it). */
  scrobbleReport: unknown;
}

const plugins = new Map<string, PluginHandlers>();
const scrobbleReportListeners = new Set<(pluginId: string, report: unknown) => void>();

function of(pluginId: string): PluginHandlers {
  let p = plugins.get(pluginId);
  if (!p) {
    p = { events: new Map(), actions: new Map(), menuActions: new Map(), nowPlayingItems: new Map(), infoFetchers: new Map(), imageFetchers: new Map(), nowPlayingFetchers: new Map(), shelfFetchers: new Map(), searchers: new Map(), continuityFetcher: null, scrobbleReport: null };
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
  addInfoFetcher(pluginId: string, key: string, fn: AnyFn) {
    of(pluginId).infoFetchers.set(key, fn);
  },
  removeInfoFetcher(pluginId: string, key: string, fn: AnyFn) {
    const p = plugins.get(pluginId);
    if (p?.infoFetchers.get(key) === fn) p.infoFetchers.delete(key);
  },
  addImageFetcher(pluginId: string, entity: string, provider: string, fn: AnyFn): () => void {
    const key = `${entity}:${provider}`;
    of(pluginId).imageFetchers.set(key, fn);
    return () => {
      const p = plugins.get(pluginId);
      if (p?.imageFetchers.get(key) === fn) p.imageFetchers.delete(key);
    };
  },
  addNowPlayingFetcher(pluginId: string, itemId: string, fn: AnyFn | null) {
    if (fn) of(pluginId).nowPlayingFetchers.set(itemId, fn);
    else of(pluginId).nowPlayingFetchers.delete(itemId);
  },
  setShelfFetcher(pluginId: string, shelfId: string, fn: AnyFn): () => void {
    of(pluginId).shelfFetchers.set(shelfId, fn);
    return () => {
      const p = plugins.get(pluginId);
      if (p?.shelfFetchers.get(shelfId) === fn) p.shelfFetchers.delete(shelfId);
    };
  },
  setSearcher(pluginId: string, providerId: string, fn: AnyFn): () => void {
    of(pluginId).searchers.set(providerId, fn);
    return () => {
      const p = plugins.get(pluginId);
      if (p?.searchers.get(providerId) === fn) p.searchers.delete(providerId);
    };
  },
  /** Ask a plugin for a Home shelf. Throws when it offers none. */
  async fetchShelf(pluginId: string, shelfId: string, limit: number): Promise<unknown> {
    const fn = plugins.get(pluginId)?.shelfFetchers.get(shelfId);
    if (!fn) throw new Error(`the plugin has no "${shelfId}" shelf`);
    return fn(limit);
  },
  /** Ask one of a plugin's search providers. Throws when it has none. */
  async search(pluginId: string, providerId: string, query: string, limit: number): Promise<unknown> {
    const fn = plugins.get(pluginId)?.searchers.get(providerId);
    if (!fn) throw new Error(`the plugin has no "${providerId}" search`);
    return fn(query, limit);
  },
  /** Run a plugin's `ui.onAction` handler (a button in its tab or panel).
   *  Throws when it has none, or when the handler fails: the caller says so. */
  async runAction(pluginId: string, actionId: string, payload: unknown): Promise<void> {
    const fn = plugins.get(pluginId)?.actions.get(actionId);
    if (!fn) throw new Error(`the plugin has no "${actionId}" action`);
    await fn(payload);
  },
  /** Run a plugin's `contextMenu.onAction` handler (a long-press item). */
  async runMenuAction(pluginId: string, actionId: string, target: unknown): Promise<void> {
    const fn = plugins.get(pluginId)?.menuActions.get(actionId);
    if (!fn) throw new Error(`the plugin has no "${actionId}" menu action`);
    await fn(target);
  },
  /** One per plugin (registering again replaces); returns its unregister. */
  setContinuityFetcher(pluginId: string, fn: AnyFn): () => void {
    of(pluginId).continuityFetcher = fn;
    return () => {
      if (plugins.get(pluginId)?.continuityFetcher === fn) of(pluginId).continuityFetcher = null;
    };
  },
  /** Ask every plugin that offers one for a session another device left, at
   *  most `timeoutMs` each; their answers, the ones that came back. */
  /** Every plugin's session, and whether any plugin answered at all (an
   *  answer of none counts; a failure or a plugin too slow doesn't): with no
   *  answer, the session kept from before still stands. */
  async continuitySessions(timeoutMs: number): Promise<{ answered: boolean; sessions: unknown[] }> {
    const asks = [...plugins].flatMap(([pluginId, p]) => {
      const fn = p.continuityFetcher;
      if (!fn) return [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<{ ok: false }>((resolve) => {
        timer = setTimeout(() => {
          console.error(`[plugin:${pluginId}] continuity handler took over ${timeoutMs} ms`);
          resolve({ ok: false });
        }, timeoutMs);
      });
      const answer = Promise.resolve()
        .then(() => fn())
        .then(
          (value) => ({ ok: true as const, value }),
          (e) => {
            console.error(`[plugin:${pluginId}] continuity handler failed`, e);
            return { ok: false as const };
          },
        );
      return [Promise.race([answer, late]).finally(() => clearTimeout(timer))];
    });
    const answers = await Promise.all(asks);
    return {
      answered: answers.some((a) => a.ok),
      sessions: answers.flatMap((a) => (a.ok && a.value != null ? [a.value] : [])),
    };
  },
  reportScrobble(pluginId: string, report: unknown) {
    of(pluginId).scrobbleReport = report;
    for (const fn of scrobbleReportListeners) fn(pluginId, report);
  },
  /** A plugin's later word on its scrobbling (`playback.reportScrobble`). */
  onScrobbleReport(fn: (pluginId: string, report: unknown) => void): () => void {
    scrobbleReportListeners.add(fn);
    return () => {
      scrobbleReportListeners.delete(fn);
    };
  },

  /** Call one event's handlers of the plugins `accept` lets through, and
   *  hand back what each answered (or threw), per plugin. */
  async callEach(name: PluginEventName, accept: (pluginId: string) => boolean, ...args: unknown[]) {
    const out: { pluginId: string; value?: unknown; error?: unknown }[] = [];
    for (const [pluginId, p] of plugins) {
      if (!accept(pluginId)) continue;
      for (const fn of p.events.get(name) ?? []) {
        try {
          out.push({ pluginId, value: await fn(...args) });
        } catch (e) {
          out.push({ pluginId, error: e });
        }
      }
    }
    return out;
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

  /** A plugin's `informationTypes.onFetch` handler, by its handler key. */
  infoFetcher(pluginId: string, key: string): AnyFn | undefined {
    return plugins.get(pluginId)?.infoFetchers.get(key);
  },

  /** Every image provider for an entity kind, plugin by plugin, each in the order it registered. */
  imageFetchers(entity: "artist" | "album"): { pluginId: string; provider: string; fetch: AnyFn }[] {
    return [...plugins].flatMap(([pluginId, p]) =>
      [...p.imageFetchers]
        .filter(([key]) => key.startsWith(`${entity}:`))
        .map(([key, fetch]) => ({ pluginId, provider: key.slice(entity.length + 1), fetch })),
    );
  },

  /** Every Now Playing line the plugins registered, with its fetcher. */
  nowPlayingLines(): { pluginId: string; itemId: string; descriptor: Record<string, unknown>; fetch: AnyFn | undefined }[] {
    return [...plugins].flatMap(([pluginId, p]) =>
      [...p.nowPlayingItems].map(([itemId, descriptor]) => ({
        pluginId,
        itemId,
        descriptor: (descriptor ?? {}) as Record<string, unknown>,
        fetch: p.nowPlayingFetchers.get(itemId),
      })),
    );
  },

  infoTypes(): { pluginId: string; typeId: string }[] {
    return [...plugins].flatMap(([pluginId, p]) => [...p.infoFetchers.keys()].map((typeId) => ({ pluginId, typeId })));
  },

  /** Forget everything a plugin registered. */
  drop(pluginId: string) {
    plugins.delete(pluginId);
  },
};
