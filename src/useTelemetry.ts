// Usage data from the webview (#13): what this webview is, `app_started`,
// unhandled errors, and a pageview per screen. Everything else the core
// reports itself (src-tauri/src/telemetry.rs).
import { useEffect } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import type { Page } from "./nav";
import { onPluginsChanged, pluginsStarted, type LoadedPlugin } from "./plugins/host";
import { reportClient, telemetryPath, track, trackScreen } from "./telemetry";
import { loadChannel } from "./update/rules";
import { classifyErrorKind } from "./utils/errorKind";

let started = false;

/** The version that last ran here: a different one now means an update. */
const VERSION_KEY = "vibo.telemetry.version";

/** `app_update` installed, counted by the version that starts after it
 *  (Android usually ends the old one mid-install). */
async function noteUpdate(): Promise<void> {
  const now = await getVersion();
  let before: string | null = null;
  try {
    before = localStorage.getItem(VERSION_KEY);
    if (before !== now) localStorage.setItem(VERSION_KEY, now);
  } catch (e) {
    console.error("Telemetry: keeping the app version failed:", e);
    return;
  }
  if (before !== null && before !== now) track("app_update", { outcome: "installed", channel: loadChannel() });
}

/** Once per webview start: the client facts, `app_started` once the plugins
 *  have had their first start (it counts the running ones), and unhandled
 *  errors as `app_error` (their kind only). */
function startTelemetry(): void {
  if (started) return;
  started = true;
  reportClient();
  noteUpdate().catch((e) => console.error("Telemetry: checking for an installed update failed:", e));
  void pluginsStarted().then(() => {
    let plugins: LoadedPlugin[] = [];
    onPluginsChanged((p) => (plugins = p))();
    const running = plugins.filter((p) => p.status.state === "active").length;
    invoke("telemetry_app_started", { channel: loadChannel(), pluginsEnabled: running }).catch((e) =>
      console.error("Telemetry: reporting the start failed:", e),
    );
  });
  window.addEventListener("error", (e) => track("app_error", { error_kind: classifyErrorKind(e.error ?? e.message), where: "window" }));
  window.addEventListener("unhandledrejection", (e) => track("app_error", { error_kind: classifyErrorKind(e.reason), where: "promise" }));
}

/** The shell's top page (`undefined`: Home) and its entry id, reported as a
 *  pageview when it changes. */
export function useTelemetry(top: Page | undefined, topId: number | undefined): void {
  useEffect(startTelemetry, []);
  useEffect(() => {
    // A Radio page reports its own screen: its tab (`trackRadioTab`).
    if (top?.kind === "radio") return;
    trackScreen(telemetryPath(top), `page:${topId ?? 0}`);
  }, [top, topId]);
}
