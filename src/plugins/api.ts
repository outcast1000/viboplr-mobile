// The plugin API as Vibo Mobile serves it: the desktop's contract
// (src/types/plugin.ts, copied), behind the worker bridge's permission gate
// (src/pluginWorker/host.ts, copied). Mobile's own: the desktop builds its API
// in hooks/usePlugins.ts around the desktop app; the methods here follow those
// (named per method), on mobile's commands.
//
// Every path of PERMISSION_TABLE is present, so a plugin never meets
// `undefined is not a function`: an implemented path works, a path mobile
// denies rejects with UNSUPPORTED_ON_MOBILE, and a path mobile will serve but
// doesn't yet rejects with NOT_YET_ON_MOBILE. Each names the path.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { SYNC_PATHS } from "../pluginWorker/host";
import { PERMISSION_TABLE, networkHosts } from "../pluginWorker/permissions";
import { abortError, armFetchAbort, isFetchAborted } from "../utils/pluginFetchAbort";
import { isDeniedPath, notYet, unsupported } from "./mobileRules";
import { events, type PluginEventName } from "./events";

type AnyFn = (...args: unknown[]) => unknown;
type ApiTree = { [key: string]: ApiTree | AnyFn };

/** What the host knows of the app right now, for the sync getters. */
export interface HostSnapshot {
  /** The playing track, metadata only (desktop `QueueTrack`). */
  currentTrack: Record<string, unknown> | null;
  isPlaying: boolean;
  /** Seconds into the playing track. */
  positionSecs: number;
  /** The queue as plugins read it (desktop `playback.getQueue`). */
  queue: { tracks: Record<string, unknown>[]; index: number };
}

export interface ApiDeps {
  pluginId: string;
  /** The plugin's granted permissions (its manifest's). */
  permissions: readonly string[];
  snapshot: () => HostSnapshot;
  notify: (message: string, kind: "info" | "error") => void;
  /** The plugins loaded, for `plugins.list`. */
  listPlugins: () => { id: string; name: string; version: string; enabled: boolean }[];
}

/** Header pairs folded like a browser does (desktop utils/pluginFetchHeaders.ts). */
function foldHeaderPairs(pairs: [string, string][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of pairs) out[k] = k in out ? `${out[k]}, ${v}` : v;
  return out;
}

/** A subscription that returns its own unsubscribe, as the desktop's do. */
function subscribe(pluginId: string, name: PluginEventName, handler: unknown): () => void {
  if (typeof handler !== "function") throw new TypeError(`${name}: the handler must be a function`);
  return events.add(pluginId, name, handler as AnyFn);
}

/** The implemented paths. Everything else comes from PERMISSION_TABLE below. */
function implemented(deps: ApiDeps): Record<string, AnyFn> {
  const { pluginId } = deps;
  return {
    log: (...args: unknown[]) => console.info(`[plugin:${pluginId}]`, ...args),

    // Desktop usePlugins.ts → storage.
    "storage.get": async (key: unknown) => {
      const value = await invoke<string | null>("plugin_storage_get", { pluginId, key });
      return value == null ? undefined : JSON.parse(value);
    },
    "storage.set": async (key: unknown, value: unknown) => {
      await invoke("plugin_storage_set", { pluginId, key, value: JSON.stringify(value) });
    },
    "storage.delete": async (key: unknown) => {
      await invoke("plugin_storage_delete", { pluginId, key });
    },

    // Desktop usePlugins.ts → network.fetch (no `insecure` on mobile).
    "network.fetch": async (url: unknown, init?: unknown) => {
      const opts = (init ?? {}) as { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number };
      const abort = armFetchAbort(pluginId, init as never, (requestId: string) => {
        invoke("plugin_fetch_cancel", { requestId }).catch((e) => console.error(`[plugin:${pluginId}] cancelling a fetch failed`, e));
      });
      let resp: { status: number; body: string; headers?: [string, string][]; url?: string };
      try {
        resp = await invoke("plugin_fetch", {
          url,
          method: opts.method ?? null,
          headers: opts.headers ?? null,
          body: opts.body ?? null,
          timeoutMs: opts.timeoutMs ?? null,
          allowedHosts: networkHosts(deps.permissions),
          requestId: abort?.requestId ?? null,
        });
      } catch (e) {
        throw isFetchAborted(e) ? abortError() : e;
      } finally {
        abort?.settle();
      }
      const pairs = resp.headers ?? [];
      const body = resp.body;
      return {
        status: resp.status,
        headers: foldHeaderPairs(pairs),
        getSetCookie: () => pairs.filter(([k]) => k === "set-cookie").map(([, v]) => v),
        url: resp.url,
        text: async () => body,
        json: async () => JSON.parse(body),
      };
    },
    "network.openUrl": async (url: unknown) => {
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) throw new TypeError("openUrl needs an http(s) URL");
      await openUrl(url);
    },
    "network.onDeepLink": (handler: unknown) => subscribe(pluginId, "deepLink", handler),

    // Sync getters: served from the host's snapshot (host.ts SYNC_PATHS).
    "playback.getCurrentTrack": () => deps.snapshot().currentTrack,
    "playback.isPlaying": () => deps.snapshot().isPlaying,
    "playback.getPosition": () => deps.snapshot().positionSecs,
    "playback.getQueue": () => deps.snapshot().queue,
    "plugins.list": () => deps.listPlugins(),
    "playback.onTrackStarted": (handler: unknown) => subscribe(pluginId, "trackStarted", handler),
    "playback.onTrackScrobbled": (handler: unknown) => subscribe(pluginId, "trackScrobbled", handler),
    "playback.reportScrobble": (report: unknown) => {
      events.reportScrobble(pluginId, report);
    },

    // Desktop usePlugins.ts → library.findTrack, through the core's folded match.
    "library.findTrack": async (query: unknown) => {
      const q = (query ?? {}) as { title?: unknown; artist?: unknown; album?: unknown };
      const title = typeof q.title === "string" ? q.title.trim() : "";
      const artist = typeof q.artist === "string" ? q.artist.trim() : "";
      if (!title || !artist) throw new Error("findTrack needs { title, artist }");
      return invoke("find_tracks_by_metadata", {
        title,
        artistName: artist,
        albumName: typeof q.album === "string" && q.album.trim() ? q.album.trim() : null,
      });
    },
    "library.onLikeChanged": (handler: unknown) => subscribe(pluginId, "likeChanged", handler),

    "ui.showNotification": (message: unknown, options?: unknown) => {
      const kind = (options as { kind?: string } | undefined)?.kind === "error" ? "error" : "info";
      deps.notify(String(message), kind);
    },
    "ui.onContextChanged": (handler: unknown) => subscribe(pluginId, "contextChanged", handler),
    "ui.onAction": (actionId: unknown, handler: unknown) => {
      events.addAction(pluginId, String(actionId), handler as AnyFn);
    },

    // Registrations the next surfaces (detail tabs, long-press sheet, Now
    // Playing, lyrics, cues) call; they are kept per plugin until then.
    "informationTypes.onFetch": (typeId: unknown, handler: unknown) => {
      events.addInfoFetcher(pluginId, String(typeId), handler as AnyFn);
    },
    "contextMenu.onAction": (actionId: unknown, handler: unknown) => {
      events.addMenuAction(pluginId, String(actionId), handler as AnyFn);
    },
    "nowPlayingInfo.registerItem": (descriptor: unknown) => {
      const d = (descriptor ?? {}) as { id?: unknown };
      if (typeof d.id !== "string" || !d.id) throw new TypeError("nowPlayingInfo.registerItem needs an id");
      return events.addNowPlayingItem(pluginId, d.id, descriptor);
    },
    "nowPlayingInfo.onFetch": (itemId: unknown, handler: unknown) => {
      events.addNowPlayingFetcher(pluginId, String(itemId), handler as AnyFn);
      return () => events.addNowPlayingFetcher(pluginId, String(itemId), null);
    },
    "lyrics.onChanged": (handler: unknown) => subscribe(pluginId, "lyricsChanged", handler),
    "cues.onChanged": (handler: unknown) => subscribe(pluginId, "cuesChanged", handler),
    "waveforms.onLookup": (handler: unknown) => subscribe(pluginId, "waveformLookup", handler),
  };
}

function setPath(tree: ApiTree, path: string, fn: AnyFn) {
  const parts = path.split(".");
  let node = tree;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (next === undefined || typeof next === "function") node[part] = {};
    node = node[part] as ApiTree;
  }
  node[parts[parts.length - 1]] = fn;
}

/** A method that fails: a rejecting promise, so a plugin's `await` sees the
 *  error. A sync getter (SYNC_PATHS, read by the bridge every tick and handed
 *  to the worker) throws instead: the bridge turns that into the error the
 *  plugin meets when it reads the value. */
function failing(path: string, error: () => Error): AnyFn {
  if ((SYNC_PATHS as readonly string[]).includes(path)) {
    return () => {
      throw error();
    };
  }
  return () => Promise.reject(error());
}

/** The whole API for one plugin. */
export function buildMobileApi(deps: ApiDeps): ApiTree {
  const impl = implemented(deps);
  const tree: ApiTree = {};
  for (const path of Object.keys(PERMISSION_TABLE)) {
    if (impl[path]) setPath(tree, path, impl[path]);
    else if (isDeniedPath(path)) setPath(tree, path, failing(path, () => unsupported(path)));
    else setPath(tree, path, failing(path, () => notYet(path)));
  }
  return tree;
}

/** For tests: which paths are served, denied, or not built yet. */
export function classifyPaths(): { implemented: string[]; denied: string[]; notYet: string[] } {
  const impl = implemented({
    pluginId: "_",
    permissions: [],
    snapshot: () => ({ currentTrack: null, isPlaying: false, positionSecs: 0, queue: { tracks: [], index: 0 } }),
    notify: () => {},
    listPlugins: () => [],
  });
  const out = { implemented: [] as string[], denied: [] as string[], notYet: [] as string[] };
  for (const path of Object.keys(PERMISSION_TABLE)) {
    if (impl[path]) out.implemented.push(path);
    else if (isDeniedPath(path)) out.denied.push(path);
    else out.notYet.push(path);
  }
  return out;
}
