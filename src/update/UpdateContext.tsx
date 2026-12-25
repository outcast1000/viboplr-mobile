import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  errText,
  humanizeUpdateError,
  loadChannel,
  loadDismissed,
  saveChannel,
  saveDismissed,
  type UpdateChannel,
  type UpdateStage,
} from "./rules";
import { track } from "../telemetry";
import { classifyErrorKind } from "../utils/errorKind";

export interface UpdateError {
  /** Which step failed: decides whether Retry re-checks or re-installs. */
  stage: UpdateStage;
  /** Plain-language sentence shown to the user. */
  message: string;
  /** Raw backend text, shown smaller under the message. */
  detail: string;
}

export interface AvailableUpdate {
  version: string;
  body: string;
  size: number;
}

export interface UpdateState {
  appVersion: string;
  channel: UpdateChannel;
  available: AvailableUpdate | null;
  checking: boolean;
  /** Downloading or waiting on Android's install dialog. */
  installing: boolean;
  progress: { downloaded: number; total: number } | null;
  /** Set for a few seconds after a manual check found nothing. */
  upToDate: boolean;
  /** Held until the user retries or dismisses it: a background failure must
   *  not vanish before anyone sees it. */
  error: UpdateError | null;
  /** Something to say that isn't an error (the user cancelled). */
  info: string | null;
  /** The banner was closed for this version. */
  dismissed: boolean;
}

interface UpdateApi extends UpdateState {
  check: () => Promise<void>;
  install: () => Promise<void>;
  setChannel: (c: UpdateChannel) => void;
  dismissError: () => void;
  dismissBanner: () => void;
}

type InstallStatus = "installed" | "cancelled" | "notAllowed";

const UpdateContext = createContext<UpdateApi | null>(null);

const FIRST_CHECK_MS = 30_000;
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * The app's own updates, from its GitHub releases (src-tauri/src/app_update.rs),
 * as on the desktop: a check 30 s after start, then daily; Settings checks on
 * demand. Updates are offered, never installed without a tap: Android asks
 * for its own confirmation anyway, and installing ends playback.
 */
export function UpdateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<UpdateState>(() => ({
    appVersion: "",
    channel: loadChannel(),
    available: null,
    checking: false,
    installing: false,
    progress: null,
    upToDate: false,
    error: null,
    info: null,
    dismissed: false,
  }));
  // The daily timer's closure must see the live channel.
  const channelRef = useRef(state.channel);
  channelRef.current = state.channel;

  const found = useCallback((update: AvailableUpdate | null) => {
    setState((s) => ({
      ...s,
      available: update,
      dismissed: update != null && loadDismissed() === update.version,
    }));
  }, []);

  useEffect(() => {
    getVersion()
      .then((v) => setState((s) => ({ ...s, appVersion: v })))
      .catch((e) => console.error("reading the app version failed", e));

    const background = async () => {
      try {
        found(await invoke<AvailableUpdate | null>("app_update_check", { channel: channelRef.current }));
      } catch (e) {
        // No interruption for an unprompted failure, but it's kept so Settings
        // shows it instead of looking idle.
        console.error("background update check failed", e);
        const detail = errText(e);
        setState((s) => (s.error ? s : { ...s, error: { stage: "check", message: humanizeUpdateError(detail, "check"), detail } }));
      }
    };
    let interval: number | undefined;
    const timer = window.setTimeout(() => {
      void background();
      interval = window.setInterval(() => void background(), CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
    return () => {
      window.clearTimeout(timer);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, [found]);

  const check = useCallback(async () => {
    setState((s) => ({ ...s, checking: true, upToDate: false, error: null, info: null }));
    try {
      const update = await invoke<AvailableUpdate | null>("app_update_check", { channel: channelRef.current });
      found(update);
      setState((s) => ({ ...s, checking: false, upToDate: update == null }));
      if (update == null) window.setTimeout(() => setState((s) => ({ ...s, upToDate: false })), 5000);
    } catch (e) {
      // A failed check must not read as "up to date".
      console.error("update check failed", e);
      const detail = errText(e);
      setState((s) => ({ ...s, checking: false, error: { stage: "check", message: humanizeUpdateError(detail, "check"), detail } }));
    }
  }, [found]);

  const install = useCallback(async () => {
    setState((s) => ({ ...s, installing: true, progress: null, error: null, info: null }));
    const stop = listen<{ downloaded: number; total: number }>("app-update-progress", (e) =>
      setState((s) => ({ ...s, progress: e.payload })),
    );
    try {
      const status = await invoke<InstallStatus>("app_update_install");
      // "installed" is counted at the next start, as the new version (Android
      // usually ends this process before the answer comes back).
      if (status !== "installed") track("app_update", { outcome: status === "notAllowed" ? "not_allowed" : "cancelled", channel: loadChannel() });
      setState((s) => ({
        ...s,
        installing: false,
        progress: null,
        info: status === "cancelled" ? "Update cancelled. It's still here when you want it." : null,
        error:
          status === "notAllowed"
            ? {
                stage: "install",
                message: "Vibo isn't allowed to install apps. Allow “Install unknown apps” for Vibo when Android asks, then try again.",
                detail: "install permission not granted",
              }
            : null,
      }));
    } catch (e) {
      console.error("installing the update failed", e);
      const detail = errText(e);
      track("app_update", { outcome: "failed", error_kind: classifyErrorKind(e), channel: loadChannel() });
      // `available` stays, so Retry has something to retry.
      setState((s) => ({
        ...s,
        installing: false,
        progress: null,
        error: { stage: "install", message: humanizeUpdateError(detail, "install"), detail },
      }));
    } finally {
      stop.then((off) => off()).catch((e) => console.error("stopping the update progress listener failed", e));
    }
  }, []);

  const setChannel = useCallback(
    (c: UpdateChannel) => {
      saveChannel(c);
      channelRef.current = c;
      setState((s) => ({ ...s, channel: c }));
      void check();
    },
    [check],
  );

  const dismissError = useCallback(() => setState((s) => ({ ...s, error: null })), []);
  const dismissBanner = useCallback(() => {
    setState((s) => {
      if (s.available) saveDismissed(s.available.version);
      return { ...s, dismissed: true };
    });
  }, []);

  const api = useMemo<UpdateApi>(
    () => ({ ...state, check, install, setChannel, dismissError, dismissBanner }),
    [state, check, install, setChannel, dismissError, dismissBanner],
  );
  return <UpdateContext.Provider value={api}>{children}</UpdateContext.Provider>;
}

export function useUpdates(): UpdateApi {
  const api = useContext(UpdateContext);
  if (!api) throw new Error("useUpdates outside UpdateProvider");
  return api;
}
