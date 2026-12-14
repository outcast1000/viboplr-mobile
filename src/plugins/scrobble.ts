// Counted plays, handed to the scrobbler plugins (Community, Last.fm): every
// plugin subscribed to `playback.onTrackScrobbled` that the user lets have
// them (Settings → Send plays to plugins; a plugin whose manifest says
// `scrobbler.defaultEnabled: false` starts off, as on the desktop).
//
// The playback service counts plays with the screen off; the core files each
// one in an outbox (plays.rs). The plugins run in the webview, so the plays
// wait there until it runs: on start, when a play counts while it is awake,
// and when the app comes back to the screen. Rules and statuses are the
// desktop's (utils/scrobblers.ts, copied); the delivery is mobile's own.

import { invoke } from "@tauri-apps/api/core";
import {
  coerceScrobbleReport,
  coerceScrobbleSettings,
  coerceScrobblerStatuses,
  scrobbleDefaultsFromPlugins,
  scrobblerAccepts,
  settleScrobbleResult,
  withScrobbleMedia,
  withScrobblerStatus,
  type ScrobbleDefaults,
  type ScrobbleReport,
  type ScrobbleSettings,
  type ScrobblerStatuses,
} from "../utils/scrobblers";
import { events } from "./events";
import { onPluginsChanged, type LoadedPlugin } from "./host";

const SETTINGS_KEY = "vibo.scrobbleSettings";
const STATUS_KEY = "vibo.scrobblerStatus";

/** A play in the core's outbox (plays.rs `OutboxPlay`). */
export interface OutboxPlay {
  id: string;
  trackId: number | null;
  title: string;
  artist: string | null;
  album: string | null;
  durationSecs: number | null;
  startedAt: number;
  isVideo: boolean;
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.error(`reading ${key} failed`, e);
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.error(`saving ${key} failed`, e);
  }
}

export function scrobbleSettings(): ScrobbleSettings {
  return coerceScrobbleSettings(readJson(SETTINGS_KEY));
}

export function scrobblerStatuses(): ScrobblerStatuses {
  return coerceScrobblerStatuses(readJson(STATUS_KEY));
}

const changeListeners = new Set<() => void>();
const changed = () => {
  for (const fn of changeListeners) fn();
};

export function onScrobbleChanged(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => {
    changeListeners.delete(fn);
  };
}

let plugins: LoadedPlugin[] = [];
onPluginsChanged((p) => {
  plugins = p;
});

export function scrobbleDefaults(): ScrobbleDefaults {
  return scrobbleDefaultsFromPlugins(plugins.map((p) => ({ id: p.id, manifest: p.rules.manifest as never })));
}

/** Switch one plugin's scrobbling on or off (audio and video alike). */
export function setScrobblerOn(pluginId: string, on: boolean) {
  writeJson(SETTINGS_KEY, withScrobbleMedia(scrobbleSettings(), pluginId, { audio: on, video: on }, scrobbleDefaults()));
  changed();
}

function record(pluginId: string, report: ScrobbleReport, song: { title?: string; artist?: string } | null) {
  writeJson(STATUS_KEY, withScrobblerStatus(scrobblerStatuses(), pluginId, report, song, Date.now()));
  changed();
}

// A plugin's later word (a queued batch landing) becomes its status line.
events.onScrobbleReport((pluginId, raw) => {
  const report = coerceScrobbleReport(raw);
  if (report) record(pluginId, report, null);
  else console.error(`[plugin:${pluginId}] reportScrobble: not a report`, raw);
});

/** The play as a scrobbler receives it: the desktop's `QueueTrack`, plus
 *  `played_at` (unix seconds it started), which only mobile sends: here a play
 *  can reach the plugin long after it counted. Pure — tested. */
export function scrobbleTrack(p: OutboxPlay): Record<string, unknown> {
  return {
    title: p.title,
    artist_name: p.artist,
    album_title: p.album,
    duration_secs: p.durationSecs,
    played_at: p.startedAt,
    ...(p.trackId != null ? { id: p.trackId } : {}),
  };
}

let running: Promise<void> | null = null;

/** Hand the waiting plays to the scrobblers. One delivery at a time. */
export function deliverPlays(): Promise<void> {
  running ??= deliver().finally(() => {
    running = null;
  });
  return running;
}

async function deliver() {
  const waiting = await invoke<OutboxPlay[]>("plays_outbox_take");
  if (waiting.length === 0) return;
  const settings = scrobbleSettings();
  const defaults = scrobbleDefaults();
  for (const play of waiting) {
    const results = await events.callEach("trackScrobbled", (id) => scrobblerAccepts(settings, id, play.isVideo, defaults), scrobbleTrack(play));
    const song = { title: play.title, artist: play.artist ?? undefined };
    for (const r of results) {
      await settleScrobbleResult(r, {
        record: (report) => record(r.pluginId, report, song),
        describeError: (e) => (e instanceof Error ? e.message : String(e)),
      });
    }
  }
  await invoke("plays_outbox_ack", { ids: waiting.map((p) => p.id) });
  console.info(`plays: handed ${waiting.length} plays to the plugins`);
}
