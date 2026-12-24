// The host's side of information types: the rows the plugins' manifests
// declare (synced into the core's store), and the one entry point every
// provider-chain walk calls to ask a provider (`invokeInfoFetch`). Mobile's
// own: the desktop does this inside hooks/usePlugins.ts (its `allInfoTypes`
// sync and `invokeInfoFetch`), which is not copied; the defaults below are
// copied from there.

import { recordPluginError } from "./pluginErrors";
import { invoke } from "@tauri-apps/api/core";
import type { InfoEntity, InfoFetchResult } from "../types/informationTypes";
import type { InvokeInfoFetch } from "../utils/infoFetchChain";
import { handlerKey, parseProviderKey, providerKey } from "../utils/providerKey";
import { CORE_SERVER_LYRICS_PROVIDER, fetchServerLyrics } from "../utils/serverLyrics";
import { events } from "./events";
import { pluginsHaveStarted, pluginsStarted } from "./host";

/** Where a type sits among its entity's tabs (desktop `DEFAULT_INFO_TYPE_ORDER`). */
const DEFAULT_INFO_TYPE_ORDER: Record<string, number> = {
  artist_stats: 100,
  artist_top_tracks: 150,
  artist_bio: 200,
  similar_artists: 500,
  album_wiki: 200,
  album_track_popularity: 300,
  song_meaning: 100,
  lyrics: 200,
  track_info: 300,
  song_bio: 350,
  track_tags: 400,
  similar_tracks: 500,
};

/** A provider's place in a type's chain (desktop `DEFAULT_INFO_TYPE_PRIORITY`;
 *  `core:server-lyrics` is seeded at 60 by the schema). */
const DEFAULT_INFO_TYPE_PRIORITY: Record<string, Record<string, number>> = {
  lyrics: { "lyrics/lrclib": 100, community: 150, genius: 200, "lyrics/lyrics-ovh": 300, google: 400 },
  artist_bio: { lastfm: 100, genius: 200 },
  album_wiki: { lastfm: 100, genius: 200 },
};

/** Names for the progress and failure lines: provider key → name. */
export const pluginNames = new Map<string, string>([[CORE_SERVER_LYRICS_PROVIDER, "Your server"]]);

interface ManifestInfoType {
  id: string;
  name: string;
  entity: string;
  displayKind: string;
  ttl: number;
  description?: string;
  provider?: string;
}

type SyncRow = [string, string, string, string, string, number, number, number, string];

/** The store rows for the running plugins' information types. Pure — tested. */
export function infoTypeRows(plugins: { id: string; informationTypes: ManifestInfoType[] }[]): SyncRow[] {
  const rows: SyncRow[] = [];
  for (const p of plugins) {
    for (const it of p.informationTypes) {
      const key = providerKey(p.id, it.provider);
      const order = DEFAULT_INFO_TYPE_ORDER[it.id] ?? 500;
      const priority = DEFAULT_INFO_TYPE_PRIORITY[it.id]?.[key] ?? 500;
      rows.push([it.id, it.name, it.entity, it.displayKind, key, it.ttl, order, priority, it.description ?? ""]);
    }
  }
  return rows;
}

const syncedListeners = new Set<() => void>();
let syncedCount = 0;

/** How many times the types were synced: a page keys its tabs on it, so the
 *  tabs it drew before the plugins started are drawn again. */
export function infoTypesVersion(): number {
  return syncedCount;
}

export function onInfoTypesSynced(fn: () => void): () => void {
  syncedListeners.add(fn);
  return () => {
    syncedListeners.delete(fn);
  };
}

/** Make the store's rows those of the plugins now running (and name them). */
export async function syncInfoTypes(
  plugins: { id: string; name: string; informationTypes: ManifestInfoType[] }[],
): Promise<void> {
  for (const p of plugins) pluginNames.set(p.id, p.name);
  await invoke("info_sync_types", { types: infoTypeRows(plugins) });
  syncedCount += 1;
  for (const fn of syncedListeners) fn();
}

/** Which plugin a provider key belongs to (`community`, `lyrics/lrclib` → `lyrics`). */
export function providerPlugin(key: string | undefined): string | undefined {
  return key ? parseProviderKey(key).pluginId : undefined;
}

/** Ask one provider (a chain row's key) for one type of one entity. */
export const invokeInfoFetch: InvokeInfoFetch = async (key: string, typeId: string, entity: InfoEntity): Promise<InfoFetchResult> => {
  if (key === CORE_SERVER_LYRICS_PROVIDER) {
    const value = await fetchServerLyrics(entity);
    return value ? { status: "ok", value } : { status: "not_found" };
  }
  if (key.startsWith("core:")) {
    // Retired at start (information.rs RETIRED_CORE_PROVIDERS); a row that
    // still reaches here is a bug, said as one.
    return { status: "error", message: `${key} doesn't answer on mobile` };
  }
  const { pluginId, provider } = parseProviderKey(key);
  let handler = events.infoFetcher(pluginId, handlerKey(typeId, provider));
  // A page opened as the app starts: wait for the plugins rather than call
  // the lookup a failure (#12). The tabs draw what's kept meanwhile.
  if (!handler && !pluginsHaveStarted()) {
    await pluginsStarted();
    handler = events.infoFetcher(pluginId, handlerKey(typeId, provider));
  }
  if (!handler) return { status: "error", message: `${pluginNames.get(pluginId) ?? pluginId} isn't running, or didn't register this lookup` };
  // The tabs leave a failed lookup out; Settings > Plugins lists it.
  const what = `lookup ${typeId}${provider ? ` (${provider})` : ""} for "${entity.name}"`;
  try {
    const result = (await handler(entity)) as InfoFetchResult;
    if (result?.status === "error") recordPluginError(pluginId, what, result.message ?? "no message");
    return result;
  } catch (e) {
    recordPluginError(pluginId, what, e);
    throw e;
  }
};
