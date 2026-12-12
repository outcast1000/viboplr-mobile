/** Recent searches: what the user typed, or the result they opened. Kept on
 *  the phone (localStorage), newest first, without repeats. */

export type Recent =
  | { kind: "query"; text: string }
  | { kind: "artist" | "album"; id: number; title: string; subtitle: string | null };

export const RECENTS_MAX = 10;
const STORAGE_KEY = "vibo.search.recents";

export function recentKey(r: Recent): string {
  return r.kind === "query" ? `query:${r.text.trim().toLowerCase()}` : `${r.kind}:${r.id}`;
}

/** `r` first; an older copy of it and anything past the cap drop off. */
export function addRecent(list: Recent[], r: Recent): Recent[] {
  if (r.kind === "query" && !r.text.trim()) return list;
  const key = recentKey(r);
  return [r, ...list.filter((x) => recentKey(x) !== key)].slice(0, RECENTS_MAX);
}

export function removeRecent(list: Recent[], r: Recent): Recent[] {
  const key = recentKey(r);
  return list.filter((x) => recentKey(x) !== key);
}

function isRecent(x: unknown): x is Recent {
  if (!x || typeof x !== "object") return false;
  const r = x as Record<string, unknown>;
  if (r.kind === "query") return typeof r.text === "string";
  return (r.kind === "artist" || r.kind === "album") && typeof r.id === "number" && typeof r.title === "string";
}

/** Whatever was saved; anything unreadable is dropped (and logged). */
export function parseRecents(raw: string | null): Recent[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isRecent).slice(0, RECENTS_MAX) : [];
  } catch (e) {
    console.error("reading recent searches failed; starting empty", e);
    return [];
  }
}

export function loadRecents(): Recent[] {
  return parseRecents(localStorage.getItem(STORAGE_KEY));
}

export function saveRecents(list: Recent[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch (e) {
    console.error("saving recent searches failed", e);
  }
}
