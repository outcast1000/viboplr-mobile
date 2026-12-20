// What a plugin may do on mobile (design doc, Plugin host; CLAUDE.md, "Deny
// what won't work"). Plugins are information only: the parts and permissions
// that add playback sources, downloads, helper programs, local files, hidden
// browser windows or the assistant are denied, and every denial fails loudly
// with UNSUPPORTED_ON_MOBILE and the name of what was denied. Never a silent
// no-op, never an empty answer.

//
// One exception, the owner's (2026-12-20): the bundled Live Radio plugin plays
// its stations (GRANTS), because most people have no server of their own.

/** The error code of every denial. */
export const UNSUPPORTED_ON_MOBILE = "UNSUPPORTED_ON_MOBILE";
/** The error code of a mobile-supported part that isn't built yet. */
export const NOT_YET_ON_MOBILE = "NOT_YET_ON_MOBILE";

export class MobileHostError extends Error {
  readonly code: string;
  constructor(code: string, what: string, why: string) {
    super(`${code}: ${what} — ${why}`);
    this.name = "MobileHostError";
    this.code = code;
  }
}

export const unsupported = (what: string) =>
  new MobileHostError(UNSUPPORTED_ON_MOBILE, what, "not available on mobile (Vibo Mobile runs a plugin's information parts only)");

export const notYet = (what: string) =>
  new MobileHostError(NOT_YET_ON_MOBILE, what, "not built in Vibo Mobile yet");

/** Manifest `contributes` keys a plugin can't have on mobile. */
export const DENIED_CONTRIBUTES: readonly string[] = [
  "streamResolvers",
  "downloadProviders",
  "searchProviders",
  "autoContinue",
  "sidebarItems",
  "visualizers",
  "webSearchProviders",
  "contextImageProviders",
  "assistant",
];

/**
 * The only names `env.get` answers, as on the desktop: the Last.fm plugin's
 * key and secret, compiled into the app at build time (plugins.rs
 * `PLUGIN_ENV_NAMES`). Not the phone's environment; every other name is denied.
 */
export const PLUGIN_ENV_NAMES: readonly string[] = ["LASTFM_API_KEY", "LASTFM_API_SECRET"];

/**
 * What a denied part is allowed for, by plugin id. Only the plugins that come
 * with the app load, and their updates must be signed by Vibo's plugin key for
 * that very id (plugin_update.rs), so an id can't be borrowed.
 *
 * Live Radio: a screen of its own, station search, and playing. What it plays
 * is still held to live stations and the user's own library (livePlay.ts).
 */
const GRANTS: Readonly<Record<string, { contributes: readonly string[]; permissions: readonly string[]; paths: readonly string[] }>> = {
  "live-radio": {
    contributes: ["sidebarItems", "searchProviders"],
    permissions: ["playback:control"],
    paths: ["playback.playTracks", "search.onQuery"],
  },
};

/**
 * Permissions denied on mobile, in the desktop's vocabulary
 * (src/pluginWorker/permissions.ts). `lyrics:write` stays allowed: lyrics go
 * to Vibo's own store.
 */
export function isDeniedPermission(perm: string, pluginId?: string): boolean {
  if (pluginId && GRANTS[pluginId]?.permissions.includes(perm)) return false;
  return (
    perm === "programs:run" ||
    perm.startsWith("exec:") ||
    (perm.startsWith("env:") && !PLUGIN_ENV_NAMES.includes(perm.slice("env:".length))) ||
    perm === "files:read" ||
    perm === "files:trash" ||
    perm === "lyrics:files" ||
    perm === "playback:control" ||
    perm.startsWith("browse:") ||
    perm === "assistant:host"
  );
}

/**
 * API paths denied on mobile: what the denied parts and permissions above
 * reach. Exact paths, or a namespace ending in ".".
 */
const DENIED_PATHS: readonly string[] = [
  // playback:control — the queue is the user's.
  "playback.onAutoContinue",
  "playback.playTrack",
  "playback.playTracks",
  "playback.insertTrack",
  "playback.insertTracks",
  "playback.playWithBackfill",
  // Playback sources.
  "playback.onStreamResolve",
  "playback.onResolveStreamByUri",
  "downloads.",
  "search.",
  // Local files: no deletion, no imports, no tag reading.
  "collections.trashPath",
  "library.replaceTrackFile",
  "library.importFile",
  "system.readAudioTags",
  // Helper programs and the environment.
  "system.exec",
  "system.programs.",
  "system.getDependency",
  "system.onDependencyInstalled",
  // Hidden browser windows.
  "network.openBrowseWindow",
  // Sharing waveforms: the phone computes none (design doc, Community plugin).
  "waveforms.onShare",
  // Desktop-sized surfaces and the assistant.
  "webSearch.",
  "contextImages.",
  "assistant.",
];

/**
 * Long-press items of bundled plugins that can only change the queue
 * (`playback:control`, denied): left off the menu rather than offered and
 * failing. Plugin id → item ids.
 */
const DENIED_MENU_ITEMS: Readonly<Record<string, readonly string[]>> = {
  // Last.fm: both play tracks through playback.playTracks / playWithBackfill.
  lastfm: ["play-full-album", "lastfm-radio"],
};

export function isDeniedPath(path: string, pluginId?: string): boolean {
  if (pluginId && GRANTS[pluginId]?.paths.includes(path)) return false;
  return DENIED_PATHS.some((d) => (d.endsWith(".") ? path.startsWith(d) : path === d));
}

export interface PluginManifest {
  id: string;
  name?: string;
  version?: string;
  runtime?: string;
  permissions?: string[];
  contributes?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface MobileManifest {
  /** The manifest with denied `contributes` keys dropped, so no UI appears for them. */
  manifest: PluginManifest;
  /** Permissions the plugin asked for that mobile denies (shown as "Not available on mobile"). */
  deniedPermissions: string[];
  /** `contributes` keys dropped. */
  deniedContributes: string[];
  /** Nothing the plugin contributes is left: shown as "Desktop only". */
  desktopOnly: boolean;
}

/** Apply the mobile rules to a manifest. */
export function forMobile(manifest: PluginManifest): MobileManifest {
  const contributes = { ...(manifest.contributes ?? {}) };
  const deniedContributes = Object.keys(contributes).filter(
    (k) => DENIED_CONTRIBUTES.includes(k) && !GRANTS[manifest.id]?.contributes.includes(k),
  );
  for (const k of deniedContributes) delete contributes[k];
  const deniedItems = DENIED_MENU_ITEMS[manifest.id] ?? [];
  if (deniedItems.length > 0 && Array.isArray(contributes.contextMenuItems)) {
    const kept = (contributes.contextMenuItems as { id?: string }[]).filter((item) => !deniedItems.includes(item.id ?? ""));
    if (kept.length > 0) contributes.contextMenuItems = kept;
    else {
      delete contributes.contextMenuItems;
      deniedContributes.push("contextMenuItems");
    }
  }
  const deniedPermissions = (manifest.permissions ?? []).filter((p) => isDeniedPermission(p, manifest.id));
  return {
    manifest: { ...manifest, contributes },
    deniedPermissions,
    deniedContributes,
    desktopOnly: deniedContributes.length > 0 && Object.keys(contributes).length === 0,
  };
}
