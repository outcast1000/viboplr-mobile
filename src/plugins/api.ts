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
import { buildEntityKey, type InfoEntity } from "../types/informationTypes";
import { fetchInfoValue, saveInfoValue, saveOwnInfoValue, sectionDataRequest } from "../utils/infoFetchChain";
import { announceLyrics } from "../utils/lyricsEvents";
import { announceCueSheet } from "../utils/cueEvents";
import { saveCueSheet } from "../cues/cueOps";
import { handlerKey } from "../utils/providerKey";
import { isDeniedPath, notYet, PLUGIN_ENV_NAMES, unsupported } from "./mobileRules";
import { events, type PluginEventName } from "./events";
import { reportAccount } from "./accounts";
import type { PluginManifestAccount } from "../types/plugin";
import { invokeInfoFetch, pluginNames } from "./information";
import { getUiContext } from "./uiContextStore";
import { fromRawSavedItem, groupSavedChanges, toRawSavedItem, type RawSyncedSavedItem } from "../utils/savedItems";

/** Longest lyrics a plugin may save (desktop utils/lyricsEditor.ts). */
const MAX_LYRICS_CHARS = 200_000;

/** A stored info value as plugins read it (desktop usePlugins.ts parsePluginJson). */
function parsePluginJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch (e) {
    // Not JSON: the raw string is the value, as on the desktop.
    console.debug("plugin info value is not JSON; passing it as text", e);
    return value;
  }
}

/** An entity a plugin built, checked (desktop usePlugins.ts informationTypes.fetch). */
function pluginEntity(entity: unknown, what: string): InfoEntity {
  const e = (entity ?? {}) as Record<string, unknown>;
  if (typeof e.name !== "string" || !e.name) throw new Error(`${what}: entity with a kind and a name is required`);
  if (!["track", "artist", "album", "tag"].includes(e.kind as string)) {
    throw new Error(`${what}: entity.kind must be "track", "artist", "album" or "tag"`);
  }
  const out: InfoEntity = { kind: e.kind as InfoEntity["kind"], name: e.name, id: typeof e.id === "number" ? e.id : 0 };
  if (typeof e.artistName === "string" && e.artistName) out.artistName = e.artistName;
  if (typeof e.albumTitle === "string" && e.albumTitle) out.albumTitle = e.albumTitle;
  if (typeof e.durationSecs === "number" && e.durationSecs > 0) out.durationSecs = e.durationSecs;
  return out;
}

export type NavigateKind = "track" | "album" | "artist";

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
  notify: (message: string, kind: "info" | "error", action?: { label: string; run: () => void }) => void;
  /** Run one of the plugin's own `ui.onAction` handlers (a notice's button). */
  runAction: (actionId: string) => void;
  /** The plugins loaded, for `plugins.list`. */
  listPlugins: () => { id: string; name: string; version: string; enabled: boolean }[];
  /** Open an entity's page (`ui.navigateToEntity`); rejects when it isn't in the library. */
  navigate: (kind: NavigateKind, ref: { name: string; artistName?: string; albumTitle?: string }) => Promise<void>;
  /** A plugin's view (its settings panel): `ui.setViewData`. */
  setViewData: (viewId: string, data: unknown) => void;
  /** The account its manifest declares (`contributes.account`), for `account.set`. */
  account?: PluginManifestAccount | null;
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

/** Call one event's handlers of the plugins `accept` lets through, without
 *  waiting for them; each failure is logged under its plugin. */
function deliver(name: PluginEventName, accept: (pluginId: string) => boolean, payload: unknown) {
  void events.callEach(name, accept, payload).then((answers) => {
    for (const a of answers) if (a.error) console.error(`[plugin:${a.pluginId}] ${name} handler failed`, a.error);
  });
}

// api.saved (desktop usePlugins.ts announceLocalSavedChange /
// announceAppliedSavedChanges): a change made here goes to the sync providers
// (`saved.sync.onLocalChange`, which the bridge lets only `saved:sync` holders
// subscribe to), a change applied from another device to the plugin that owns
// the collection. Neither reaches the other side, so nothing echoes.
function announceLocalSavedChange(raw: RawSyncedSavedItem) {
  deliver("savedLocalChange", () => true, fromRawSavedItem(raw));
}

function announceAppliedSavedChanges(raws: RawSyncedSavedItem[]) {
  for (const { pluginId, change } of groupSavedChanges(raws.map(fromRawSavedItem))) {
    deliver("savedChanged", (id) => id === pluginId, change);
    for (const fn of appliedListeners) fn(pluginId);
  }
}

/** The app's own owners of saved items (live radio's favorites, under the
 *  plugin id it had): told when another device's changes were applied. */
const appliedListeners = new Set<(owner: string) => void>();
export function onSavedApplied(fn: (owner: string) => void): () => void {
  appliedListeners.add(fn);
  return () => appliedListeners.delete(fn);
}

/** Changes the core made to saved items (live radio's favorites), for the
 *  sync providers, as a plugin's own `saved.put` would be. */
export function announceCoreSavedChanges(raws: RawSyncedSavedItem[]) {
  for (const raw of raws) announceLocalSavedChange(raw);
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

    // Desktop usePlugins.ts → saved: items that follow the user to their
    // other devices (db/saved_items.rs). A plugin reaches only its own
    // collections; the sync half is for a provider granted `saved:sync` (the
    // Community plugin).
    "saved.list": async (collection: unknown) => {
      const rows = await invoke<{ key: string; value: string; changedAt: number }[]>("plugin_saved_list", { pluginId, collection });
      return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value), changedAt: r.changedAt }));
    },
    "saved.put": async (collection: unknown, key: unknown, value: unknown) => {
      if (value === undefined) throw new Error("api.saved.put needs a value (use remove to delete an item)");
      const change = await invoke<RawSyncedSavedItem | null>("plugin_saved_write", { pluginId, collection, key, value: JSON.stringify(value) });
      if (change) announceLocalSavedChange(change);
    },
    "saved.remove": async (collection: unknown, key: unknown) => {
      const change = await invoke<RawSyncedSavedItem | null>("plugin_saved_write", { pluginId, collection, key, value: null });
      if (change) announceLocalSavedChange(change);
    },
    "saved.onChanged": (collection: unknown, handler: unknown) => {
      if (typeof handler !== "function") throw new TypeError("saved.onChanged: the handler must be a function");
      return subscribe(pluginId, "savedChanged", (change: { collection?: unknown } | undefined) =>
        change?.collection === collection ? (handler as AnyFn)(change) : undefined,
      );
    },
    "saved.sync.listAll": async () => (await invoke<RawSyncedSavedItem[]>("plugin_saved_list_all")).map(fromRawSavedItem),
    "saved.sync.apply": async (items: unknown) => {
      if (items != null && !Array.isArray(items)) throw new TypeError("saved.sync.apply needs a list of items");
      const changed = await invoke<RawSyncedSavedItem[]>("plugin_saved_apply", { items: (items ?? []).map(toRawSavedItem) });
      announceAppliedSavedChanges(changed);
      return changed.length;
    },
    "saved.sync.onLocalChange": (handler: unknown) => subscribe(pluginId, "savedLocalChange", handler),

    // Desktop usePlugins.ts → env.get: two build-time names only (plugins.rs
    // plugin_getenv). The bridge has already checked the plugin's `env:<NAME>`.
    "env.get": async (name: unknown) => {
      if (typeof name !== "string" || !PLUGIN_ENV_NAMES.includes(name)) throw unsupported(`env.get("${String(name)}")`);
      // null when this build has no value, as on the desktop.
      return invoke<string | null>("plugin_getenv", { key: name });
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
    "playback.onStreamTitle": (handler: unknown) => subscribe(pluginId, "streamTitle", handler),
    "home.onFetchShelf": (shelfId: unknown, handler: unknown) => {
      if (typeof handler !== "function") throw new TypeError("home.onFetchShelf: the handler must be a function");
      return events.setShelfFetcher(pluginId, String(shelfId), handler as AnyFn);
    },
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
    // Desktop usePlugins.ts → the play history: the Community plugin's shared
    // history reads it (merging past plays) and adds the other devices' plays.
    "library.getHistoryPlayCount": async () => invoke<number>("get_history_play_count"),
    "library.getHistoryPlaysPage": async (opts?: unknown) => {
      const o = (opts ?? {}) as { beforeTs?: number | null; beforeId?: number | null; limit?: number };
      return invoke("get_history_plays_page", { beforeTs: o.beforeTs ?? null, beforeId: o.beforeId ?? null, limit: o.limit ?? 20000 });
    },
    // Desktop usePlugins.ts → listLikes / applyLikes: the Community plugin's
    // same likes on every device.
    "library.listLikes": async () => invoke("plugin_list_likes"),
    "library.applyLikes": async (likes: unknown) => {
      if (!Array.isArray(likes)) throw new TypeError("applyLikes needs a list of likes");
      return invoke<number>("plugin_apply_likes", {
        likes: likes.map((l: { kind?: unknown; name?: unknown; artistName?: unknown; liked?: unknown; updatedAt?: unknown }) => ({
          kind: String(l?.kind ?? ""),
          name: String(l?.name ?? ""),
          artistName: typeof l?.artistName === "string" ? l.artistName : null,
          liked: Number(l?.liked) || 0,
          updatedAt: Math.floor(Number(l?.updatedAt) || 0),
        })),
      });
    },
    "library.recordHistoryPlaysBatch": async (plays: unknown) => {
      if (!Array.isArray(plays)) throw new TypeError("recordHistoryPlaysBatch needs a list of plays");
      const tuples = plays.map((p: { artist?: unknown; track?: unknown; playedAt?: unknown }) => [String(p?.artist ?? ""), String(p?.track ?? ""), Math.floor(Number(p?.playedAt))]);
      const [imported, skipped] = await invoke<[number, number]>("plugin_record_history_plays_batch", { plays: tuples });
      return { imported, skipped };
    },

    "ui.showNotification": (message: unknown, options?: unknown) => {
      const o = (options ?? {}) as { kind?: string; action?: { label?: unknown; id?: unknown } };
      const kind = o.kind === "error" ? "error" : "info";
      // A button on the notice runs the plugin's own `ui.onAction(id)` handler.
      const a = o.action;
      const action =
        a && typeof a.label === "string" && typeof a.id === "string"
          ? { label: a.label, run: () => deps.runAction(a.id as string) }
          : undefined;
      deps.notify(String(message), kind, action);
    },
    // Desktop usePlugins.ts → ui.getContext (utils/uiContext.ts).
    "ui.getContext": async () => getUiContext(),
    "ui.onContextChanged": (handler: unknown) => subscribe(pluginId, "contextChanged", handler),
    "ui.onAction": (actionId: unknown, handler: unknown) => {
      events.addAction(pluginId, String(actionId), handler as AnyFn);
    },

    // Desktop usePlugins.ts → library.ftsTracks, through the core's search.
    "library.ftsTracks": async (query: unknown, opts?: unknown) => {
      const o = (opts ?? {}) as { limit?: number; offset?: number };
      const page = await invoke<{ tracks: unknown[] | null }>("search_kind", {
        query: String(query ?? ""),
        entity: "track",
        offset: o.offset ?? 0,
        limit: o.limit ?? 50,
      });
      return page.tracks ?? [];
    },

    // Desktop usePlugins.ts → informationTypes. Every walk goes through the
    // copied utils/infoFetchChain.ts, so a plugin gets the answer a page shows.
    "informationTypes.onFetch": (typeId: unknown, handler: unknown, opts?: unknown) => {
      if (typeof handler !== "function") throw new TypeError("informationTypes.onFetch: the handler must be a function");
      const key = handlerKey(String(typeId), (opts as { provider?: string } | undefined)?.provider);
      events.addInfoFetcher(pluginId, key, handler as AnyFn);
      return () => events.removeInfoFetcher(pluginId, key, handler as AnyFn);
    },
    // Desktop usePlugins.ts → imageProviders.onFetch. Mobile asks them when
    // an artist or album has no picture (src/art/entityImages.ts).
    "imageProviders.onFetch": (entity: unknown, handler: unknown, opts?: unknown) => {
      if (entity !== "artist" && entity !== "album") {
        throw notYet(`imageProviders.onFetch("${String(entity)}")`);
      }
      if (typeof handler !== "function") throw new TypeError("imageProviders.onFetch: the handler must be a function");
      const provider = (opts as { provider?: unknown } | undefined)?.provider;
      return events.addImageFetcher(pluginId, entity, typeof provider === "string" && provider ? provider : pluginId, handler as AnyFn);
    },
    "informationTypes.fetch": async (typeId: unknown, entity: unknown, opts?: unknown) => {
      if (typeof typeId !== "string" || !typeId) throw new Error("informationTypes.fetch: typeId is required");
      const o = (opts ?? {}) as { pluginId?: string; force?: boolean };
      return fetchInfoValue({
        typeId,
        entity: pluginEntity(entity, "informationTypes.fetch"),
        pluginId: o.pluginId,
        force: o.force,
        invokeInfoFetch,
        pluginNames,
      });
    },
    "informationTypes.getValue": async (typeId: unknown, entity: unknown) => {
      const entityKey = buildEntityKey(pluginEntity(entity, "informationTypes.getValue"));
      const rows = await invoke<[number, string, string, string, number][]>("info_get_values_for_entity", { entityKey });
      const hit = rows.find((r) => r[1] === typeId);
      return hit ? { typeId: hit[1], value: parsePluginJson(hit[2]), status: hit[3], fetchedAt: hit[4] } : null;
    },
    "informationTypes.getValuesForEntity": async (entity: unknown) => {
      const entityKey = buildEntityKey(pluginEntity(entity, "informationTypes.getValuesForEntity"));
      const rows = await invoke<[number, string, string, string, number][]>("info_get_values_for_entity", { entityKey });
      return rows.map(([, typeId, value, status, fetchedAt]) => ({ typeId, value: parsePluginJson(value), status, fetchedAt }));
    },
    "informationTypes.setSectionData": async (typeId: unknown, entity: unknown, data: unknown) => {
      await saveOwnInfoValue({ pluginId, ...sectionDataRequest(typeId, entity, data) });
    },

    // Desktop usePlugins.ts → lyrics.save, without `lyrics:files` (denied on
    // mobile): the song's lyrics in Vibo's own store.
    "lyrics.save": async (track: unknown, lyrics: unknown) => {
      const t = (track ?? {}) as { title?: unknown; artistName?: unknown; albumTitle?: unknown };
      const l = (lyrics ?? {}) as { kind?: unknown; text?: unknown };
      const title = typeof t.title === "string" ? t.title.trim() : "";
      if (!title) throw new Error("lyrics.save: track.title is required");
      if (l.kind !== "synced" && l.kind !== "plain") throw new Error('lyrics.save: kind must be "synced" or "plain"');
      if (typeof l.text !== "string" || !l.text.trim()) throw new Error("lyrics.save: text is required");
      if (l.text.length > MAX_LYRICS_CHARS) throw new Error(`lyrics.save: text is longer than ${MAX_LYRICS_CHARS} characters`);
      const entity: InfoEntity = { kind: "track", name: title, id: 0 };
      if (typeof t.artistName === "string" && t.artistName) entity.artistName = t.artistName;
      if (typeof t.albumTitle === "string" && t.albumTitle) entity.albumTitle = t.albumTitle;
      const value = { text: l.text, kind: l.kind };
      await saveInfoValue({ typeId: "lyrics", entity, value });
      announceLyrics(entity, value, "plugin", { pluginId });
      return { savedTo: "app" as const };
    },

    "ui.setViewData": (viewId: unknown, data: unknown) => {
      deps.setViewData(String(viewId), data);
    },
    "ui.navigateToEntity": async (kind: unknown, ref: unknown) => {
      const r = (ref ?? {}) as { name?: unknown; artistName?: unknown; albumTitle?: unknown };
      if ((kind !== "track" && kind !== "album" && kind !== "artist") || typeof r.name !== "string" || !r.name) {
        throw new Error("ui.navigateToEntity: a kind (track, album or artist) and a name are required");
      }
      await deps.navigate(kind, {
        name: r.name,
        artistName: typeof r.artistName === "string" ? r.artistName : undefined,
        albumTitle: typeof r.albumTitle === "string" ? r.albumTitle : undefined,
      });
    },
    // Only the actions that exist on mobile: opening a page.
    "ui.requestAction": async (action: unknown, payload: unknown) => {
      const m = /^navigate-to-(track|album|artist)$/.exec(String(action));
      if (!m) throw unsupported(`ui.requestAction("${String(action)}")`);
      const r = (payload ?? {}) as { name?: unknown; title?: unknown; artistName?: unknown; albumTitle?: unknown };
      const name = typeof r.name === "string" ? r.name : typeof r.title === "string" ? r.title : "";
      if (!name) throw new Error(`ui.requestAction("${String(action)}"): a name is required`);
      await deps.navigate(m[1] as NavigateKind, {
        name,
        artistName: typeof r.artistName === "string" ? r.artistName : undefined,
        albumTitle: typeof r.albumTitle === "string" ? r.albumTitle : undefined,
      });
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
    // Desktop usePlugins.ts → cues. The save fills the album and length from
    // the library when the plugin doesn't say (a declared length wins: a
    // shared sheet was timed to its author's copy); the core normalizes it
    // and emits `cue-sheet-changed`, so an open Now Playing picks it up.
    // Other plugins hear of it through `cues.onChanged`; this one doesn't.
    "cues.get": (title: unknown, artistName?: unknown) =>
      invoke("cue_sheet_get", { title: String(title ?? ""), artistName: typeof artistName === "string" ? artistName : null }),
    "cues.list": () => invoke("cue_sheet_list"),
    "cues.set": async (title: unknown, artistName: unknown, sheet: unknown, meta?: unknown) => {
      const t = typeof title === "string" ? title.trim() : "";
      if (!t) throw new Error("cues.set: a title is required");
      const a = typeof artistName === "string" && artistName.trim() ? artistName.trim() : null;
      const m = (meta ?? {}) as { author?: unknown; albumName?: unknown; durationSecs?: unknown };
      const row = await saveCueSheet<{ title: string; artistName: string | null; updatedAt: number }>({ title: t, artistName: a }, sheet, {
        author: typeof m.author === "string" ? m.author : null,
        albumName: typeof m.albumName === "string" ? m.albumName : null,
        durationSecs: typeof m.durationSecs === "number" ? m.durationSecs : null,
      });
      announceCueSheet({ title: row.title, artistName: row.artistName }, "saved", "plugin", { pluginId, updatedAt: row.updatedAt });
      return row;
    },
    "cues.delete": async (title: unknown, artistName?: unknown) => {
      const t = typeof title === "string" ? title.trim() : "";
      if (!t) throw new Error("cues.delete: a title is required");
      const a = typeof artistName === "string" && artistName.trim() ? artistName.trim() : null;
      const existed = await invoke<boolean>("cue_sheet_delete", { title: t, artistName: a });
      if (existed) announceCueSheet({ title: t, artistName: a }, "deleted", "plugin", { pluginId });
      return existed;
    },
    "cues.onChanged": (handler: unknown) => subscribe(pluginId, "cuesChanged", handler),
    "waveforms.onLookup": (handler: unknown) => subscribe(pluginId, "waveformLookup", handler),
    // Home's "Continue from …" card asks it (src/home/continue.ts).
    // Mobile's own (#12): who is signed in to the plugin's service.
    "account.set": (state: unknown) => reportAccount(pluginId, deps.account ?? null, state),

    "continuity.onFetch": (handler: unknown) => {
      if (typeof handler !== "function") throw new TypeError("continuity.onFetch: the handler must be a function");
      return events.setContinuityFetcher(pluginId, handler as AnyFn);
    },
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
    // Denied first: some paths are implemented for one plugin only.
    if (isDeniedPath(path)) setPath(tree, path, failing(path, () => unsupported(path)));
    else if (impl[path]) setPath(tree, path, impl[path]);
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
    navigate: async () => {},
    setViewData: () => {},
    runAction: () => {},
  });
  const out = { implemented: [] as string[], denied: [] as string[], notYet: [] as string[] };
  for (const path of Object.keys(PERMISSION_TABLE)) {
    if (isDeniedPath(path)) out.denied.push(path);
    else if (impl[path]) out.implemented.push(path);
    else out.notYet.push(path);
  }
  return out;
}
