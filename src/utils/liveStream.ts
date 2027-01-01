// Copied from ViboPLR src/utils/liveStream.ts @ 0683dd7b; trimmed for mobile.
// Cut: the reconnect schedule (the playback service reconnects: LiveStation.kt),
// and the Now Playing display and remembered title (the service keeps the title
// across reconnects; `onAir` below is mobile's own).
// Added here: a title signed with the station ("Song by Artist - Station on
// site.com"); `parseStreamSong` is pinned to `stream_song` (narration.rs) by
// the stream-songs.json fixture.
import type { QueueEntry } from "../queue/types";

/** The song a station says it is playing, read out of its stream title. */
export interface StreamSong {
  artistName: string;
  title: string;
}

const fold = (s: string) => s.trim().toLowerCase();

/** The last path segment of a URL with and without its query — what mpv
 *  reports as the media title until real stream metadata arrives. */
function urlNames(url: string | null | undefined): string[] {
  if (!url) return [];
  const last = url.split("/").pop() ?? "";
  const bare = last.split(/[?#]/)[0];
  const names = [url, last, bare];
  try {
    names.push(decodeURIComponent(last), decodeURIComponent(bare));
  } catch {
    // Not percent-encoded text: the raw spellings above are all there is.
  }
  return names.filter(Boolean).map(fold);
}

/**
 * The stream title worth showing, or null when it says nothing: empty, only
 * punctuation ("-", " - "), the station's own name, or a URL's basename.
 */
export function cleanStreamTitle(
  raw: string,
  stationName: string | null | undefined,
  urls: ReadonlyArray<string | null | undefined>,
): string | null {
  const title = raw.replace(/\s+/g, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(title)) return null;
  if (stationName && fold(title) === fold(stationName)) return null;
  if (/^https?:\/\//i.test(title)) return null;
  const folded = fold(title);
  if (urls.some((u) => urlNames(u).includes(folded))) return null;
  return title;
}

/** Words that mark a break, not a song, when they are a whole side of the title. */
const NOT_A_SONG = /^(advert(isement|s|ising)?|ads?|commercial( break)?|station id|jingle|news|unknown( artist)?|n\/a|on air|live)$/i;

/** A web address: only a station signs its titles with one. */
const SITE = /\b[a-z0-9-]+\.(com|net|org|fm|radio|eu)\b/i;

/** The title without the station's signature at its end, or null when it has
 *  none: a web address, or the station's name (with more after it, only for a
 *  name of several words: "One" also starts "One Vision"). */
function withoutSignature(title: string, station: string): string | null {
  const m = /^(.+)\s+[-–—]\s+(.+)$/.exec(title);
  if (!m) return null;
  const last = fold(m[2]);
  const named = station !== "" && (last === station || (/\s/.test(station) && last.startsWith(`${station} `)));
  return named || SITE.test(last) ? m[1].trim() : null;
}

/**
 * "Artist - Title" as a song, or null when the title doesn't have that shape.
 * Advisory: stations type these by hand, so treat the answer as a guess — it
 * is good enough to look up and to offer, never to write to a library row by.
 *
 * The first spaced dash separates ("Artist - Song - Live" keeps its tail in
 * the title). A title that repeats the station's name on one side ("Groove
 * Salad - SomaFM") is the station talking about itself.
 *
 * A title signed with the station at its end is read without it, and then
 * "Title by Artist" counts too. Unsigned it doesn't: "Stand by Me" is a title.
 */
export function parseStreamSong(title: string | null, stationName?: string | null): StreamSong | null {
  if (!title) return null;
  const station = fold(stationName ?? "");
  const unsigned = withoutSignature(title.trim(), station);
  const text = unsigned ?? title.trim();
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(text);
  const by = !dash && unsigned != null ? /^(.+)\s+by\s+(.+)$/i.exec(text) : null;
  if (!dash && !by) return null;
  const artistName = (dash ? dash[1] : by![2]).trim();
  const song = (dash ? dash[2] : by![1]).trim();
  if (!/[\p{L}\p{N}]/u.test(artistName) || !/[\p{L}\p{N}]/u.test(song)) return null;
  if (NOT_A_SONG.test(artistName) || NOT_A_SONG.test(song)) return null;
  if (station && (fold(artistName) === station || fold(song) === station)) return null;
  return { artistName, title: song };
}

/** What a stream title is: the radio service's word, which the playback
 *  service asks for (the core's `live_radio/classify.rs`). `waiting` (being
 *  asked) and `local` (not asked, or no answer) leave it to the title's looks.
 *  Mobile's own. */
export type TitleVerdict = { kind: "waiting" | "local" | "not-song" } | { kind: "song"; artist: string; title: string };

/** A station's title as it is shown (null: it says nothing), and the song it
 *  names, for everything on this side. Mobile's own. */
export function readStreamTitle(raw: string, station: string, verdict?: TitleVerdict | null): { text: string | null; song: StreamSong | null } {
  const text = cleanStreamTitle(raw, station, []);
  if (verdict?.kind === "song") return { text: text ?? raw, song: { artistName: verdict.artist, title: verdict.title } };
  return { text, song: verdict?.kind === "not-song" ? null : parseStreamSong(text, station) };
}

/** What to show and look up for the entry that plays. Mobile's own. */
export interface OnAir {
  title: string;
  /** Artist · album; for a station the artist and the station, or "Live radio". */
  subtitle: string;
  /** The song playing, for likes, lyrics and the plugins: a station is never
   *  one itself, so null until it names one (desktop `playingSong`). */
  song: { title: string; artist: string | null; album: string | null; durationSecs: number | null } | null;
}

export function onAir(entry: QueueEntry, streamTitle: string | null | undefined, verdict?: TitleVerdict | null): OnAir {
  if (!entry.live) {
    return {
      title: entry.title,
      subtitle: [entry.artist, entry.album].filter(Boolean).join(" · "),
      song: { title: entry.title, artist: entry.artist, album: entry.album, durationSecs: entry.durationSecs },
    };
  }
  const { text, song } = readStreamTitle(streamTitle ?? "", entry.title, verdict);
  if (song) {
    return {
      title: song.title,
      subtitle: `${song.artistName} · ${entry.title}`,
      song: { title: song.title, artist: song.artistName, album: null, durationSecs: null },
    };
  }
  return text ? { title: text, subtitle: entry.title, song: null } : { title: entry.title, subtitle: "Live radio", song: null };
}
