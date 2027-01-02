// Copied from ViboPLR src/utils/stationOpen.ts @ 10254851; trimmed for mobile.
/**
 * A radio station found outside Vibo: a `viboplr://station` link, a `.pls` /
 * `.m3u` file, an address pasted into Search.
 *
 * Addresses are untrusted (any page can fire the link), so only http(s) ones of
 * a sane length get further, and names are cut to plain single-line text.
 */

export interface StationAddress {
  url: string;
  name: string | null;
}

const MAX_URL = 2048;
const MAX_NAME = 200;

/** The normalized address, or null when it isn't an http(s) one. */
export function stationUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!/^https?:\/\//i.test(text) || text.length > MAX_URL || /\s/.test(text)) return null;
  try {
    return new URL(text).hostname ? text : null;
  } catch {
    return null; // Not a URL: the answer, not a failure.
  }
}

export function stationName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex -- control characters are what is being removed
  const text = raw.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, MAX_NAME).trim();
  return text || null;
}

/** The entries with a usable address, cleaned. */
export function stationAddresses(entries: ReadonlyArray<{ url: unknown; name?: unknown }>): StationAddress[] {
  return entries.flatMap((e) => {
    const url = stationUrl(e.url);
    return url ? [{ url, name: stationName(e.name) }] : [];
  });
}

// ---- Mobile's own ----------------------------------------------------------

/** The host an address really goes to, without "www.": never the text before
 *  an "@", which a link can make look like another site. */
export function stationHost(url: string): string {
  return new URL(url).hostname.replace(/^www\./i, "");
}

/** The different stations among a file's entries (the Live Radio plugin's
 *  `differentStations`, v0.15.0): differently named ones. The same name again
 *  ("(#2 - 41/500) Groove"), or no name beside named ones, is a mirror; with
 *  no names at all, every entry is a mirror of the first. */
export function differentStations(entries: StationAddress[]): StationAddress[] {
  const named = new Map<string, StationAddress>();
  for (const e of entries) {
    const name = stationName(e.name?.replace(/\(#\d+[^)]*\)/g, " "))?.replace(/\s+:/g, ":");
    if (name && !named.has(name.toLowerCase())) named.set(name.toLowerCase(), { url: e.url, name });
  }
  return named.size > 0 ? [...named.values()] : entries.slice(0, 1);
}
