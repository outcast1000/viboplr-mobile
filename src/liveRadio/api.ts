// Live radio, the app's own (#11): the core's commands (src-tauri/src/live_radio/)
// and what a station's row says. The wording is the Live Radio plugin's
// (outcast1000/viboplr-live-radio @ da8b84c, v0.7.0), which the desktop keeps.

import { invoke } from "@tauri-apps/api/core";
import type { RawSyncedSavedItem } from "../utils/savedItems";
import { stationHost, type StationAddress } from "../utils/stationOpen";

/** What a search by song found a station playing. */
export interface SongMatch {
  artist: string;
  title: string;
  at: number | null;
  onAir: boolean;
  /** Matching plays this week. */
  plays: number;
  /** For a station that played it earlier: what it is on now, if known. */
  now?: OnAirSong;
  /** All the station's tags, by `tagKey` (the station keeps three). */
  keys?: string[];
  /** `at` is when the song started (the On air tab), said as such. */
  started?: boolean;
}

/** A station, as the core keeps it (`live_radio::Station`). */
export interface Station {
  id: string;
  uuid: string | null;
  name: string;
  url: string;
  image: string | null;
  /** Its own website, as saved or listed: open it through `websiteOf`. */
  homepage?: string | null;
  country: string | null;
  tags: string[];
  codec: string | null;
  bitrate: number | null;
  ownName?: boolean;
  addedAt?: number;
  /** A favorite's place once the user moved it; the core sorts by it. */
  rank?: number;
  /** The user's note on a favorite: lines of text. */
  note?: string;
  formerUrls?: string[];
  listenersToday?: number;
  offline?: boolean;
  workedAt?: number;
  match?: SongMatch;
  [extra: string]: unknown;
}

export interface OnAirSong {
  artist: string;
  title: string;
  at: number | null;
}

export interface Mine {
  favorites: Station[];
  /** Recently played, favorites left out. */
  recents: Station[];
}

/** A station listened to for a minute or more (`live_radio::listening`). */
export interface ListenedStation {
  /** The user's own copy when there is one. */
  station: Station;
  secs: number;
  /** In the month asked for. */
  monthSecs: number;
  /** Listens of two minutes or more. */
  listens: number;
}

export interface Listening {
  stations: ListenedStation[];
  /** The Radio page lists the favorites most listened first. */
  favoritesByListening: boolean;
}

export interface SearchPage {
  stations: Station[];
  more: boolean;
  similarTags: string[];
}

export interface Filters {
  query: string;
  genre: string;
  country: string;
  /** One of the country's regions, as the directory spells it. */
  state: string;
  language: string;
  /** The least bitrate in kbps; 0 for any. */
  minBitrate: number;
  order: string;
  similarTags: string[];
}

/** One option of a Discover filter (`live_radio::directory::Choice`). */
export interface Choice {
  value: string;
  label: string;
}

export interface Taste {
  tag: string;
  label: string;
  why: string;
}

export interface Suggestions {
  groups: (Taste & { stations: Station[] })[];
  popular: Station[];
  popularLabel: string;
  at: number;
}

/** Home's two shelves; no station is on both. */
export interface Shelves {
  favorites: Station[];
  suggested: Station[];
}

export interface HeardSong {
  at: number;
  title: string;
  artist: string;
  station: string;
  stationUrl: string | null;
}

/** A row of the On air tab (`live_radio::on_air::AirEntry`). */
export interface AirEntry {
  station: Station;
  song: OnAirSong;
  /** When the song started (unix ms). */
  since: number | null;
  /** Its rank among the directory's most played stations. */
  rank: number | null;
  /** All its tags, by `tagKey`. */
  keys: string[];
  countryCode: string | null;
}

/** A page of what a station played, newest first. */
export interface History {
  /** Null: the station isn't in the directory, so nothing is known. */
  uuid: string | null;
  /** The radio service follows it (keeps its playlist). */
  followed: boolean;
  plays: OnAirSong[];
  more: boolean;
  /** Where the next page starts. */
  before: string | null;
  /** For a station it doesn't follow: what it is on now. */
  now: OnAirSong | null;
}

/** A song of "Earlier on this station" (`live_radio::earlier`). */
export interface EarlierSong {
  artist: string;
  title: string;
  at: number;
  /** From since the user tuned in. */
  since: boolean;
  like: -1 | 0 | 1;
  inLibrary: boolean;
}

/** The last songs before the one on the air, newest first. */
export interface Earlier {
  songs: EarlierSong[];
  /** When the user last started the station (unix ms). */
  tunedIn: number | null;
  /** What the radio service has to say about it. */
  service: "followed" | "not-followed" | "not-listed" | "not-asked" | "failed";
  error: string | null;
}

/** What the app was opened with (`live_radio::opened`): a station link, or a
 *  `.pls` / `.m3u` file and what it holds. */
export type Opened =
  | { kind: "link"; link: string }
  /** A file still being read: `live-radio-opened` comes again once it is. */
  | { kind: "reading" }
  | { kind: "file"; name: string | null; file: StationFile };

export type StationFile =
  | { kind: "stations"; entries: { url: string; name: string | null }[] }
  /** A list of songs. */
  | { kind: "playlist" }
  | { kind: "hls" }
  | { kind: "tooLarge" }
  | { kind: "unreadable" };

export type RadioTab = "home" | "onair" | "discover" | "heard";

export const radio = {
  /** The move from the plugin's storage: a failure to say, favorites for the sync providers (once). */
  status: () => invoke<{ error: string | null; changes: RawSyncedSavedItem[] }>("live_radio_status"),
  mine: () => invoke<Mine>("live_radio_mine"),
  refresh: (force: boolean) => invoke<Mine>("live_radio_refresh", { force }),
  setFavorite: (station: Station, on: boolean) => invoke<Mine>("live_radio_set_favorite", { station, on }),
  /** Move a favorite to just after the favorite `after`, or to the top. */
  moveFavorite: (id: string, after: string | null) => invoke<void>("live_radio_move_favorite", { id, after }),
  /** A favorite's name and note; null leaves one as it is. An empty name gives
   *  back the directory's; answers why that couldn't be had yet, if so. */
  editFavorite: (id: string, name: string | null, note: string | null) => invoke<string | null>("live_radio_edit_favorite", { id, name, note }),
  /** The user's copy of a station (a favorite, else a recent one), if any. */
  stationAt: (s: Station) =>
    invoke<{ station: Station; favorite: boolean }>("live_radio_station_at", { id: s.id, url: s.url, name: s.name, image: s.image }),
  played: (station: Station) => invoke<void>("live_radio_played", { station }),
  /** How long each station was listened to, in all and in `month` ("2027-01"). */
  listening: (month: string) => invoke<Listening>("live_radio_listening", { month }),
  clearListening: () => invoke<void>("live_radio_listening_clear"),
  setFavoritesOrder: (byListening: boolean) => invoke<void>("live_radio_set_favorites_order", { byListening }),
  add: (url: string, name: string | null) => invoke<Station>("live_radio_add", { url, name }),
  /** What was opened from outside and not taken yet, once. */
  opened: () => invoke<Opened | null>("live_radio_opened"),
  /** The user's own copy of the station at an address, else the directory's; null when neither knows it. */
  identify: (url: string) => invoke<Station | null>("live_radio_identify", { url }),
  /** The station with the stream its .pls / .m3u address names (read from it). */
  withStream: (station: Station) => invoke<Station>("live_radio_with_stream", { station }),
  search: (filters: Filters, offset: number, similarId: string | null) =>
    invoke<SearchPage>("live_radio_search", { filters, offset, similarId }),
  /** Stations playing a song now or earlier this week, each with its `match`;
   *  with `limit`, a short list with room for both. */
  searchSongs: (query: string, limit?: number) => invoke<Station[]>("live_radio_search_songs", { query, limit: limit ?? null }),
  countries: () => invoke<Choice[]>("live_radio_countries"),
  languages: () => invoke<Choice[]>("live_radio_languages"),
  /** A country's regions, by its ISO code. */
  regions: (country: string) => invoke<Choice[]>("live_radio_regions", { country }),
  settings: () => invoke<{ country: string; language: string }>("live_radio_settings"),
  setCountry: (country: string) => invoke<void>("live_radio_set_country", { country }),
  setLanguage: (language: string) => invoke<void>("live_radio_set_language", { language }),
  suggestions: (force: boolean) => invoke<Suggestions>("live_radio_suggestions", { force }),
  /** Home's shelves as kept (no network). */
  shelvesKept: () => invoke<Shelves>("live_radio_shelves_kept"),
  /** The same with fresh suggestions; `refresh` is what refreshes the favorites. */
  shelves: () => invoke<Shelves>("live_radio_shelves"),
  find: (query: string, limit: number) => invoke<Station[]>("live_radio_find", { query, limit }),
  onAir: (uuids: string[]) => invoke<Record<string, OnAirSong>>("live_radio_on_air", { uuids }),
  onAirList: (force: boolean) => invoke<{ rows: AirEntry[]; at: number }>("live_radio_on_air_list", { force }),
  history: (station: Station, before: string | null) => invoke<History>("live_radio_history", { station, before }),
  /** The songs before the one on the air on the station the queue entry `key`
   *  plays; `retry` asks the radio service again after it failed. */
  earlier: (key: string, station: Station, retry: boolean) => invoke<Earlier>("live_radio_earlier", { key, url: station.url, name: station.name, retry }),
  /** With `stationUrls` (every address the station is known by), that station's songs. */
  heard: (limit: number, stationUrls?: string[] | null, stationName?: string | null) =>
    invoke<{ songs: HeardSong[]; total: number }>("live_radio_heard", { limit, stationUrls: stationUrls ?? null, stationName: stationName ?? null }),
  clearHeard: () => invoke<void>("live_radio_heard_clear"),
};

/** Discover's genres: Radio Browser's most used tags mix genres, countries
 *  and regions, so the list is chosen by hand. */
export const GENRES = [
  "ambient", "blues", "chillout", "christmas", "classical", "classic rock", "country", "dance",
  "disco", "drum and bass", "electronic", "folk", "funk", "hip hop", "house", "indie", "jazz",
  "latin", "lounge", "metal", "news", "oldies", "pop", "punk", "reggae", "rock", "soul",
  "sports", "talk", "techno", "trance", "world music", "80s", "90s",
];

/** Discover's qualities: the least bitrate in kbps, "0" for any. */
export const QUALITIES: Choice[] = [
  { value: "0", label: "Any quality" },
  { value: "128", label: "128 kbps or more" },
  { value: "192", label: "192 kbps or more" },
  { value: "320", label: "320 kbps or more" },
];

export const ORDERS: { value: string; label: string }[] = [
  { value: "clickcount", label: "Most played" },
  { value: "clicktrend", label: "Trending" },
  { value: "votes", label: "Most voted" },
  { value: "bitrate", label: "Highest bitrate" },
  { value: "name", label: "Name" },
];

export type AirSort = "recent" | "popular" | "name";
export const AIR_SORTS: { value: AirSort; label: string }[] = [
  { value: "recent", label: "Song just started" },
  { value: "popular", label: "Most played stations" },
  { value: "name", label: "Station name" },
];

/** Which half of a song search the On air tab shows. */
export type AirShow = "both" | "now" | "earlier";

export const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---- What a row says (pure; tested) ---------------------------------------

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
const startOfDay = (t: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const daysBetween = (then: number, now: number) => Math.round((startOfDay(now) - startOfDay(then)) / 86400000);

/** "1 listener today", "940 listeners today", "2.1k …", "12k …". */
export function formatListeners(n: number | null | undefined): string | null {
  if (!n || n <= 0) return null;
  const short =
    n < 1000 ? String(n) : n < 10000 ? `${Math.floor(n / 100) / 10}k` : n < 1000000 ? `${Math.floor(n / 1000)}k` : `${Math.floor(n / 100000) / 10}M`;
  return `${short}${n === 1 ? " listener today" : " listeners today"}`;
}

/** "Offline since 14:20", "Offline since yesterday", "Offline for 5 days",
 *  or "Offline" when it never worked. */
export function formatOffline(workedAt: number | null | undefined, now: number): string {
  if (!workedAt) return "Offline";
  const days = daysBetween(workedAt, now);
  const d = new Date(workedAt);
  if (days <= 0) return `Offline since ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days === 1) return "Offline since yesterday";
  return `Offline for ${days} days`;
}

/** "14:20", "Yesterday 14:20", "2026-12-01 14:20". */
export function formatWhen(at: number, now: number): string {
  const d = new Date(at);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const days = daysBetween(at, now);
  if (days === 0) return time;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

/** "just now", "12 min ago", "3 h ago", "yesterday", "4 days ago". */
export function formatAgo(at: number, now: number): string {
  const mins = Math.floor((now - at) / 60000);
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export const formatSong = (s: { artist: string; title: string }) => `${s.artist} \u2013 ${s.title}`;

/** The station's country, tags, quality and today's listeners (or since when
 *  it is offline); "Your station" when nothing is known. */
export function describe(s: Station, now: number): string {
  const quality = [s.codec, s.bitrate ? `${s.bitrate} kbps` : null].filter(Boolean).join(" ");
  const parts = [
    s.offline ? formatOffline(s.workedAt, now) : null,
    s.country,
    (s.tags ?? []).join(", "),
    quality,
    s.offline ? null : formatListeners(s.listenersToday),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Your station";
}

/** What a song search found a station playing. */
export function describeMatch(m: SongMatch, now: number): string {
  const week = m.plays > 1 ? ` \u00b7 ${m.plays}\u00d7 this week` : "";
  if (m.onAir) return `On air now: ${formatSong(m)}${m.started && m.at ? `, started ${formatAgo(m.at, now)}` : ""}${week}`;
  const text = `Played ${m.at ? formatAgo(m.at, now) : "this week"}: ${formatSong(m)}${week}`;
  return m.now ? `${text} \u00b7 now: ${formatSong(m.now)}` : text;
}

/** A note on one line, for a row. */
export const noteLine = (note: string | null | undefined) => (note ?? "").replace(/\s*\n+\s*/g, " \u2014 ");

/** A row's subtitle: what it plays first (the song a search found, else
 *  what is on air), then the user's note on it, then what `describe` says,
 *  then how long it was listened to ("12 h listened"). */
export function subtitle(s: Station, onAir: OnAirSong | null, now: number, note?: string | null, listened?: string | null): string {
  const lead = s.match ? describeMatch(s.match, now) : onAir ? `On air: ${formatSong(onAir)}` : null;
  const own = [lead, noteLine(note)].filter(Boolean);
  const rest = describe(s, now);
  return [...own, (own.length || listened) && rest === "Your station" ? null : rest, listened].filter(Boolean).join(" \u00b7 ");
}

/** Whether any of Discover's filters is set (the name and the order aren't filters). */
export const isFiltered = (f: Filters) => !!(f.genre || f.country || f.state || f.language || f.minBitrate);

/** Why Discover found nothing, naming the filters when they are in the way. */
export function nothingFound(f: Filters): string {
  const filtered = isFiltered(f);
  let text: string;
  if (f.similarTags.length) text = `No other stations share these tags${filtered ? " and match your filters" : ""}.`;
  else if (filtered) text = `${f.query ? "No station called that matches" : "No station matches"} your filters. Try others, or clear them.`;
  else text = "No station is called that. Try another name.";
  if (f.language) text += ` Many stations don't say their language: try ${f.country ? "without it" : "a country instead"}.`;
  return text;
}

/** A station known only by its address, under the name given or its host's. */
export const stationAtAddress = ({ url, name }: StationAddress): Station => ({
  id: url, uuid: null, name: name ?? stationHost(url), url, image: null, country: null, tags: [], codec: null, bitrate: null,
});

/** Whether an address is a playlist file, which names the stream (the core's
 *  `is_playlist_url`). */
export const isPlaylistFile = (url: string) => /\.(pls|m3u)$/i.test(url.split(/[?#]/)[0]);

/** Every address a station is known by. */
export const stationUrls = (s: Station) => [s.url, ...(s.formerUrls ?? [])];

/** One station: the same id, or an address in common. */
export const sameStation = (a: Station, b: Station) => a.id === b.id || stationUrls(b).some((u) => stationUrls(a).includes(u));

/** A station's website when it is one the browser can open (http or https):
 *  what sync and the directory bring is checked here, before it is offered or
 *  opened. The scheme in lower case, as Android's browsers are found by it. */
export function websiteOf(s: Pick<Station, "homepage">): string | null {
  const h = typeof s.homepage === "string" ? s.homepage.trim() : "";
  return /^https?:\/\/[^\s/]/i.test(h) ? h.replace(/^https?/i, (scheme) => scheme.toLowerCase()) : null;
}

/** At least two letters or digits: what a search by song needs. */
export const songQueryOk = (q: string) => q.replace(/[\s!-/:-@[-`{-~]/g, "").length >= 2;

/** What splits a credit into artists (the plugin's rule, the desktop's
 *  `splitArtistCredit`): never "and" or "+", which sit inside band names. */
const CREDIT_SEPARATORS = /\s*(?:,|;|\/|&|\s(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s)\s*/i;

/** The artist "Radios playing this artist" searches for a song's credit: the
 *  first one long enough to search ("X, Clean Bandit" is "Clean Bandit"), or
 *  the whole credit when only that is ("X & Y"). null: nothing is, so the
 *  entry is left out. */
export function creditedArtist(credit: string | null | undefined): string | null {
  const whole = (credit ?? "").trim();
  return whole.split(CREDIT_SEPARATORS).find(songQueryOk) ?? wholeArtist(whole);
}

/** The same for an artist's own sheet: the name whole ("AC/DC" is one artist). */
export function wholeArtist(name: string): string | null {
  return songQueryOk(name) ? name.trim() : null;
}

/** The sheets' entry for `artist`, and the page it opens (`airPage`). */
export const airMenuItems = (artist: string | null) => (artist ? [{ id: "on-air", label: "Radios playing this artist" }] : []);
export const airPage = (artist: string) => ({ kind: "radio", tab: "onair", query: artist }) as const;

/** A station the queue plays, known only by what the queue holds. */
export function stationOfEntry(e: { title: string; imageUrl: string | null; stationUrl?: string }): Station | null {
  if (!e.stationUrl) return null;
  return { id: e.stationUrl, uuid: null, name: e.title, url: e.stationUrl, image: e.imageUrl, country: null, tags: [], codec: null, bitrate: null };
}

// ---- On air (pure; tested) -------------------------------------------------

/** One spelling of a tag: "Hip-Hop" and "hip_hop" are "hip hop" (the core's `tag_key`). */
export const tagKey = (name: string) =>
  name.trim().toLowerCase().replace(/&/g, " and ").replace(/[-_/]+/g, " ").replace(/\s+/g, " ").trim();

/** Lower case, accents dropped: "Beyoncé" and "BEYONCE" read the same. */
export const foldText = (s: string) => s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** The words of a filter, folded, punctuation dropped. */
export const filterWords = (query: string) => foldText(query).replace(/[!-/:-@[-`{-~]/g, " ").split(/\s+/).filter(Boolean);

/** Whether tags (by `tagKey`) include `genre`, or a kind of it ("rock" takes "classic rock"). */
function hasGenre(keys: string[], genre: string): boolean {
  const g = tagKey(genre);
  return !g || keys.some((k) => k === g || ` ${k} `.includes(` ${g} `));
}

/** On air rows matching every word of `query` (in the artist, the title or
 *  the station's name) and `genre`, in `sort` order. */
export function filterAir(rows: AirEntry[], query: string, genre: string, sort: AirSort): AirEntry[] {
  const words = filterWords(query);
  const hit = rows.filter((e) => {
    if (!hasGenre(e.keys, genre)) return false;
    if (!words.length) return true;
    const text = foldText(`${e.song.artist} ${e.song.title} ${e.station.name}`);
    return words.every((w) => text.includes(w));
  });
  if (sort === "popular") return [...hit].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  if (sort === "name") {
    return [...hit].sort((a, b) => {
      const x = foldText(a.station.name), y = foldText(b.station.name);
      return x < y ? -1 : x > y ? 1 : 0;
    });
  }
  return hit;
}

/** The genres among the rows with how many have each, for the genre sheet. */
export function airGenres(rows: AirEntry[]): { value: string; label: string }[] {
  return GENRES.flatMap((g) => {
    const n = rows.filter((e) => hasGenre(e.keys, g)).length;
    return n ? [{ value: g, label: `${capitalized(g)} (${n})` }] : [];
  });
}

/** An On air row as a station row: what it plays leads, with when it started. */
export const airStation = (e: AirEntry): Station => ({
  ...e.station,
  match: { artist: e.song.artist, title: e.song.title, at: e.since, onAir: true, plays: 0, started: true },
});

/** A song search's list for the On air tab, each station once. `now`: the
 *  loaded stations the filter kept (`hits`), with their plays this week when
 *  the search found them on air too, then others the search found on air.
 *  `earlier`: the ones that played it this week, latest first. `found` is the
 *  search's answer, narrowed by `genre` as the hits were. */
export function airSearchList(hits: AirEntry[], found: Station[], genre: string): { now: Station[]; earlier: Station[] } {
  const answer = new Map(found.map((s) => [s.uuid, s.match]));
  const listed = new Set(hits.map((e) => e.station.uuid));
  const now = hits.map((e) => {
    const s = airStation(e);
    const m = answer.get(e.station.uuid);
    return m?.onAir && s.match ? { ...s, match: { ...s.match, plays: m.plays } } : s;
  });
  const earlier: Station[] = [];
  for (const s of found) {
    if (!s.match || listed.has(s.uuid) || !hasGenre(s.match.keys ?? [], genre)) continue;
    listed.add(s.uuid);
    (s.match.onAir ? now : earlier).push(s);
  }
  return { now, earlier };
}
