// Copied from ViboPLR src/hooks/useAppUpdater.ts @ ce2ca650; trimmed for mobile.
// Only humanizeUpdateError and errText, with Android's install failures added;
// the hook itself is rewritten as src/update/UpdateContext.tsx.

export type UpdateChannel = "stable" | "beta";
export type UpdateStage = "check" | "install";

const CHANNEL_KEY = "vibo.update.channel";
const DISMISSED_KEY = "vibo.update.dismissed";

export function loadChannel(): UpdateChannel {
  try {
    return localStorage.getItem(CHANNEL_KEY) === "beta" ? "beta" : "stable";
  } catch (e) {
    console.error("reading the update channel failed", e);
    return "stable";
  }
}

export function saveChannel(channel: UpdateChannel) {
  try {
    localStorage.setItem(CHANNEL_KEY, channel);
  } catch (e) {
    console.error("saving the update channel failed", e);
  }
}

/** The version whose banner the user closed; it comes back for the next one. */
export function loadDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch (e) {
    console.error("reading the dismissed update failed", e);
    return null;
  }
}

export function saveDismissed(version: string) {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch (e) {
    console.error("saving the dismissed update failed", e);
  }
}

/** Backend errors come back as strings; keep them short enough to show. */
export function errText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.length > 300 ? `${msg.slice(0, 300)}…` : msg;
}

/** "48.2 MB" */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * Turn an updater error into something a user can act on. The raw text is a
 * transport detail that reads as an app bug; each branch names the real
 * situation instead. The raw text stays available as the detail.
 */
export function humanizeUpdateError(raw: string, stage: UpdateStage): string {
  const s = raw.toLowerCase();
  // Android's installer (tauri-plugin-vibo-update), by code.
  if (s.includes("install_conflict")) {
    return "Android refused the update: it isn't signed like the Vibo installed on this phone (a debug or differently signed build). Uninstall Vibo, then install the new version from GitHub.";
  }
  if (s.includes("install_storage")) {
    return "There isn't enough free space on the phone to install the update.";
  }
  if (s.includes("install_incompatible")) {
    return "This update doesn't support this phone.";
  }
  if (s.includes("install_invalid")) {
    return "Android says the downloaded update is damaged. Try again.";
  }
  if (s.includes("install_blocked")) {
    return "Android blocked the install (a device policy or Play Protect).";
  }
  if (s.includes("checksum") || s.includes("the release says")) {
    return "The downloaded update didn't match the release and was not installed. Try again.";
  }
  if (s.includes("out of space") || s.includes("no space")) {
    return "There isn't enough free space on the phone to download the update.";
  }
  if (s.includes("no pending update")) {
    return "That update is no longer ready. Check for updates again.";
  }
  if (/\b(500|502|503|504)\b/.test(s) || s.includes("service unavailable")) {
    return "GitHub is temporarily unavailable. Try again in a few minutes.";
  }
  if (s.includes("403") || s.includes("429") || s.includes("rate limit")) {
    return "GitHub is limiting requests from this connection. Try again later.";
  }
  if (
    s.includes("dns") ||
    s.includes("resolve") ||
    s.includes("connect") ||
    s.includes("network") ||
    s.includes("timed out") ||
    s.includes("timeout") ||
    s.includes("interrupted")
  ) {
    return stage === "check"
      ? "Couldn't reach GitHub to check for updates. Check your connection and try again."
      : "The download was interrupted. Check your connection and try again.";
  }
  return stage === "check" ? "Couldn't check for updates." : "The update couldn't be installed.";
}
