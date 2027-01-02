// Copied from ViboPLR src/utils/appLinks.ts @ 10254851; trimmed for mobile.
/**
 * Parsing for the public "play this station in Vibo" deep link, which any web
 * page can put behind a button:
 *
 *   viboplr://station?url=…[&name=…]
 *
 * The desktop's `play` and `open` links aren't served here. Which links come
 * this way at all is the core's (`live_radio/opened.rs`): the others go to the
 * plugins.
 */
import { stationName, stationUrl, type StationAddress } from "./stationOpen";

/** The station a link names; null when it has no usable address. */
export function parseStationLink(raw: string): StationAddress | null {
  const m = /^viboplr:\/\/station\/?(?:\?([\s\S]*))?$/i.exec(raw.trim());
  if (!m) return null;
  const params = new URLSearchParams(m[1] ?? "");
  const url = stationUrl(params.get("url"));
  return url ? { url, name: stationName(params.get("name")) } : null;
}
