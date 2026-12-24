// What went wrong in each plugin lately, for Settings > Plugins (#12). The
// app hides a failure of information that's nice to have (a Now Playing
// line, an info lookup) from the screens; it lands here instead, so nothing
// is swallowed. Kept in memory: the latest few per plugin, this run only.

export interface PluginError {
  at: number;
  /** What was asked: `Now Playing line "Plays"`, `lookup lyrics`. */
  what: string;
  message: string;
}

/** How many errors each plugin keeps. */
export const KEEP_PER_PLUGIN = 20;

const errors = new Map<string, PluginError[]>();
const listeners = new Set<() => void>();

/** The error as text. Never throws: it runs while another error is handled
 *  (a circular object or a BigInt would make JSON.stringify throw). */
export function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/** Logs the failure with its context and keeps it for the plugin's list. */
export function recordPluginError(pluginId: string, what: string, error: unknown, now = Date.now()) {
  const message = describe(error);
  console.error(`[plugin:${pluginId}] ${what} failed`, error);
  const list = [{ at: now, what, message: message || "no message" }, ...(errors.get(pluginId) ?? [])].slice(0, KEEP_PER_PLUGIN);
  errors.set(pluginId, list);
  for (const fn of listeners) fn();
}

/** The plugin's recent errors, newest first. */
export function pluginErrors(pluginId: string): PluginError[] {
  return errors.get(pluginId) ?? [];
}

export function onPluginErrors(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** For tests. */
export function clearPluginErrors() {
  errors.clear();
}
