// Copied from ViboPLR src/utils/historyView.ts @ d0c97b9e; trimmed for mobile.
// Pure parts of the History screen: its tabs, the time ranges and labels.
// Cut: the persisted settings (view modes, sort bar) and the queue-entry
// builder, which the phone does through the core's queue.

export type HistoryTab = "recent" | "tracks" | "artists";
export type HistoryRange = "30-days" | "year" | "all-time";

export const HISTORY_TABS: readonly HistoryTab[] = ["recent", "tracks", "artists"];

export const HISTORY_RANGES: { key: HistoryRange; label: string }[] = [
  { key: "30-days", label: "30 days" },
  { key: "year", label: "Year" },
  { key: "all-time", label: "All time" },
];

/** One range for the whole view (desktop owner decision, 2026-11-12); it
 *  opens on the last 30 days, what the rankings always showed. */
export const DEFAULT_HISTORY_RANGE: HistoryRange = "30-days";

/** Rows per page. */
export const HISTORY_PAGE_SIZE = 50;

/** The `sinceTs` a range sends (unix seconds), or null for all time. */
export function rangeSinceTs(range: HistoryRange, nowSecs: number = Math.floor(Date.now() / 1000)): number | null {
  if (range === "all-time") return null;
  return nowSecs - (range === "30-days" ? 30 : 365) * 86400;
}

export function playsLabel(n: number): string {
  return `${n} play${n === 1 ? "" : "s"}`;
}

/** When a play happened, as a phone shows it: "Just now", "12 min ago",
 *  "3 h ago", "Yesterday", then the date. (Mobile addition.) */
export function playedAgo(playedAtSecs: number, nowSecs: number = Math.floor(Date.now() / 1000)): string {
  const s = Math.max(0, nowSecs - playedAtSecs);
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  const played = new Date(playedAtSecs * 1000);
  const now = new Date(nowSecs * 1000);
  const days = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(played.getFullYear(), played.getMonth(), played.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return `${Math.floor(s / 3600)} h ago`;
  if (days === 1) return "Yesterday";
  return played.toLocaleDateString(undefined, { day: "numeric", month: "short", year: played.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
