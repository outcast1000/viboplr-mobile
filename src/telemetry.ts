// Copied from ViboPLR src/telemetry.ts @ 0626e32c; trimmed for mobile.
// Cut: the consent mirror (the core keeps the switch: src-tauri/src/telemetry.rs),
// plugin view tabs (mobile has no plugin views), the desktop's view names and
// `sourceClass`. Added: `reportClient`, mobile's page paths, the radio tab.
// The core buckets counts (`bucket` in telemetry.rs), so `bucketCount` is cut too.
import { invoke } from "@tauri-apps/api/core";
import type { Page } from "./nav";
import type { RadioTab } from "./liveRadio/api";

/**
 * Anonymous usage telemetry (#13).
 *
 * Events go to the self-hosted Umami at stats.viboplr.com through the core's
 * `telemetry_track` (custom events) and `telemetry_pageview` (the screen the
 * user opened, `trackScreen`). The core adds the app, Android and WebView
 * versions, the WebView's User-Agent and the per-launch session, keeps the
 * queue across process deaths, and decides whether anything is sent at all:
 * the user's switch (Settings > About) lives there, because most events
 * happen while Android has this webview paused. Builds without a website id
 * (dev, forks) send nothing.
 *
 * Never pass PII (titles, names, addresses, ids that map to a person, free
 * text): enum-like values and counts only. The core drops anything else.
 */

type TelemetryProps = Record<string, string | number | boolean>;

let warnedOnce = false;

function warnOnce(e: unknown): void {
  // Fire-and-forget: telemetry failures must never surface to the user or
  // break a flow. But log the FIRST failure once, never per event.
  if (!warnedOnce) {
    warnedOnce = true;
    console.error("Telemetry failed (further errors suppressed):", e);
  }
}

/** Tell the core what this webview is (its User-Agent goes on every send,
 *  the core's own events included). Once per start. */
export function reportClient(): void {
  invoke("telemetry_set_client", {
    userAgent: navigator.userAgent,
    screen: `${window.screen.width}x${window.screen.height}`,
    language: navigator.language,
  }).catch(warnOnce);
}

/**
 * Failure events that can repeat once per song or per error for a whole
 * session: at most this many of each per launch, as on the desktop. (The
 * core caps its own `playback_error` the same way.)
 */
export const CAPPED_EVENTS: ReadonlySet<string> = new Set(["app_error"]);
export const CAPPED_EVENT_LIMIT = 20;
const cappedCounts = new Map<string, number>();

/** How long a screen must stay before it counts as viewed. */
export const SCREEN_SETTLE_MS = 500;
// The screen on display and the key of the page on it (what tells artist A
// from artist B; kept in memory only, never sent).
let currentPath: string | null = null;
let currentPageKey: string | null = null;
let reportedPageKey: string | null = null;
let settleTimer: ReturnType<typeof setTimeout> | null = null;

/** The screen on display now (a `telemetryPath`), `/` before the first. */
export function currentScreen(): string {
  return currentPath ?? "/";
}

export function track(event: string, props?: TelemetryProps): void {
  if (CAPPED_EVENTS.has(event)) {
    const sent = cappedCounts.get(event) ?? 0;
    if (sent >= CAPPED_EVENT_LIMIT) return;
    cappedCounts.set(event, sent + 1);
  }
  // `url` files the event under the screen it happened on.
  invoke("telemetry_track", { name: event, url: currentScreen(), props: props ?? null }).catch(warnOnce);
}

function sendPageview(): void {
  if (settleTimer !== null || currentPath === null || currentPageKey === reportedPageKey) return;
  reportedPageKey = currentPageKey;
  invoke("telemetry_pageview", { url: currentPath }).catch(warnOnce);
}

/**
 * The user is now on `path` (from `telemetryPath`), showing the page
 * `pageKey` (anything that tells two pages of one kind apart; never sent).
 * Reported as a pageview once it has stayed `SCREEN_SETTLE_MS`; the same
 * page reported again is not a new view.
 */
export function trackScreen(path: string, pageKey: string = path): void {
  currentPath = path;
  currentPageKey = pageKey;
  if (settleTimer !== null) clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    settleTimer = null;
    sendPageview();
  }, SCREEN_SETTLE_MS);
}

/** A Radio page on screen shows `tab`: each tab is reported as a screen of
 *  its own. The page reports this itself (the shell doesn't), because only
 *  it knows the tab it shows. */
export function trackRadioTab(tab: RadioTab, pageKey: string): void {
  trackScreen(`/radio/${tab}`, `${pageKey}:${tab}`);
}

/**
 * The coarse screen path a page is reported under: never an entity's name or
 * id. A plugin's settings page is `/plugin/<pluginId>/settings`.
 */
export function telemetryPath(page: Page | undefined): string {
  if (!page) return "/home";
  switch (page.kind) {
    case "album":
    case "artist":
    case "tag":
    case "browse":
    case "search":
    case "history":
    case "liked":
    case "downloads":
    case "station":
    case "queue":
      return `/${page.kind}`;
    case "nowPlaying":
      return "/now-playing";
    case "settings":
      return page.section ? `/settings/${page.section}` : "/settings";
    case "pluginSettings":
      return `/plugin/${page.pluginId}/settings`;
    case "account":
      return `/plugin/${page.pluginId}/account`;
    case "radio":
      // The tab it opens on; the page itself reports the tab it shows
      // (`trackRadioTab`).
      return `/radio/${page.tab ?? "home"}`;
  }
}

// A station started from a screen, waiting to play (`stationStarting`).
let pendingStation: { source: string } | null = null;

/** A station was handed to the player from the screen on display. It counts
 *  as `station_played` once the player says it plays (`notePlayback`). */
export function stationStarting(source: string = stationSource()): void {
  pendingStation = { source };
}

/** The station never reached the player (the play failed): nothing to count. */
export function stationFailed(): void {
  pendingStation = null;
}

/** What the player plays now: a station, a song, or nothing. A station that
 *  plays after `stationStarting` is reported once; a song in between drops it
 *  (that station never played). */
export function notePlayback(playing: "station" | "song" | null): void {
  if (!pendingStation || playing === null) return;
  if (playing === "station") track("station_played", { source: pendingStation.source });
  pendingStation = null;
}

/** Where a station was started from, by the screen it was started on. */
export function stationSource(path: string = currentScreen()): string {
  if (path === "/home") return "home";
  if (path === "/search") return "search";
  if (path.startsWith("/radio/")) return `radio_${path.slice("/radio/".length)}`;
  if (path === "/station") return "station";
  if (path === "/now-playing" || path === "/queue") return "now_playing";
  return "other";
}
