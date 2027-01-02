// How long each station was listened to (#29), for the Radio page and a
// station's row and page. The player counts, the core keeps it
// (`live_radio/listening.rs`); here it is read again every minute while it is
// on screen. The wording and the lists are the Live Radio plugin's
// (`formatListened`, `topListened`, `mostListenedSection`; v0.15.0).

import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePageActive } from "../ui/PageFrame";
import { radio, stationUrls, type ListenedStation, type Listening, type Station } from "./api";
import { onRadioChanges, TabVisible } from "./hooks";

// ---- What is said and listed (pure; tested) ---------------------------------

/** A month as the player names it, by the phone's clock: "2027-01". */
export function monthKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** "45 min", "2.5 h", "12 h", "130 h". */
export function formatListened(secs: number): string {
  const min = Math.floor(secs / 60);
  if (min < 60) return `${min} min`;
  const h = min / 60;
  return `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)} h`;
}

/** Most listened shows this many stations. */
const TOP_SHOWN = 10;
/** Stations listened to for less aren't listed. */
const LISTED_SECS = 60;

const secsIn = (l: ListenedStation, monthOnly: boolean) => (monthOnly ? l.monthSecs : l.secs);

/** The stations listened to for a minute or more, most first. */
export function topListened(stations: ListenedStation[], monthOnly: boolean): ListenedStation[] {
  return stations
    .filter((l) => secsIn(l, monthOnly) >= LISTED_SECS)
    .sort((a, b) => secsIn(b, monthOnly) - secsIn(a, monthOnly) || (a.station.id < b.station.id ? -1 : 1));
}

/** By id, by the address a station has now, and by any it had or has. */
interface Index {
  id: Map<string, ListenedStation>;
  url: Map<string, ListenedStation>;
  any: Map<string, ListenedStation>;
}
const indexes = new WeakMap<ListenedStation[], Index>();

/** The time listened to a station, found as the core does (`listening.rs`):
 *  by its id, by its address, and by one either had before unless the
 *  directory lists them as two. */
export function listenedTo(stations: ListenedStation[], s: Station): ListenedStation | undefined {
  let index = indexes.get(stations);
  if (!index) {
    index = { id: new Map(), url: new Map(), any: new Map() };
    for (const l of stations) {
      index.id.set(l.station.id, l);
      if (!index.url.has(l.station.url)) index.url.set(l.station.url, l);
      for (const url of stationUrls(l.station)) if (!index.any.has(url)) index.any.set(url, l);
    }
    indexes.set(stations, index);
  }
  const now = index.id.get(s.id) ?? index.url.get(s.url);
  if (now) return now;
  for (const url of stationUrls(s)) {
    const l = index.any.get(url);
    if (l && (!l.station.uuid || !s.uuid || l.station.uuid === s.uuid)) return l;
  }
  return undefined;
}

/** Most listened's rows: the stations and their order as `settled`, each with
 *  its time as of `latest`, so a count that grows moves nothing (#9). */
export function mostListened(settled: ListenedStation[], latest: ListenedStation[], monthOnly: boolean): ListenedStation[] {
  return topListened(settled, monthOnly)
    .slice(0, TOP_SHOWN)
    .map((l) => listenedTo(latest, l.station) ?? l);
}

/** "This month: 14 h on 6 stations". */
export function listenedTotal(stations: ListenedStation[], monthOnly: boolean): string {
  const top = topListened(stations, monthOnly);
  if (!top.length) return monthOnly ? "Nothing yet this month." : "Nothing yet.";
  const total = formatListened(top.reduce((sum, l) => sum + secsIn(l, monthOnly), 0));
  return `${monthOnly ? "This month" : "All time"}: ${total} on ${top.length} ${top.length === 1 ? "station" : "stations"}`;
}

/** "12 h this month" or "12 h listened". */
export const listenedText = (l: ListenedStation, monthOnly: boolean) => `${formatListened(secsIn(l, monthOnly))} ${monthOnly ? "this month" : "listened"}`;

/** The favorites, most listened first; the user's order breaks ties. */
export function byListening(favorites: Station[], settled: ListenedStation[]): Station[] {
  const secs = (s: Station) => listenedTo(settled, s)?.secs ?? 0;
  return [...favorites].sort((a, b) => secs(b) - secs(a));
}

// ---- Reading it -------------------------------------------------------------

interface State {
  /** What the core answered last, and when (`performance.now()`). */
  latest: (Listening & { at: number }) | null;
  error: string | null;
}

/** One for the app: every list of stations says the time. */
let state: State = { latest: null, error: null };
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const current = () => state;
function put(next: State) {
  state = next;
  for (const fn of listeners) fn();
}

let asking: Promise<void> | null = null;
/** An answer asked for before a clear, or a choice of order, is out of date. */
let changes = 0;

export function readListening(): Promise<void> {
  if (asking) return asking;
  const before = changes;
  const ask: Promise<void> = radio
    .listening(monthKey(Date.now()))
    .then((l) => {
      if (before === changes) put({ latest: { ...l, at: performance.now() }, error: null });
    })
    .catch((e) => {
      console.error("reading how long stations were listened to failed", e);
      if (before === changes) put({ ...state, error: String(e) });
    })
    .finally(() => {
      if (asking === ask) asking = null;
    });
  asking = ask;
  return ask;
}

function change(over: Partial<Listening>): Listening {
  changes++;
  asking = null;
  const latest = { stations: [], favoritesByListening: false, ...state.latest, ...over, at: performance.now() };
  put({ latest, error: null });
  return latest;
}

/** Forget it all. Answers with what is left: no station. */
export async function clearListening(): Promise<Listening> {
  await radio.clearListening();
  return change({ stations: [] });
}

/** The order the Radio page lists the favorites in. Shown at once. */
export async function setFavoritesByListening(on: boolean): Promise<void> {
  change({ favoritesByListening: on });
  try {
    await radio.setFavoritesOrder(on);
  } catch (e) {
    change({ favoritesByListening: !on });
    throw e;
  }
}

const EVERY_MS = 60 * 1000;

/** Whether what asks is on screen: its page, its tab and the app. */
function useOnScreen(): boolean {
  const page = usePageActive();
  const tab = useContext(TabVisible);
  const [app, setApp] = useState(() => typeof document === "undefined" || !document.hidden);
  useEffect(() => {
    const look = () => setApp(!document.hidden);
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  return page && tab && app;
}

/** How long stations were listened to, kept current while on screen. */
export function useListening(): State {
  const onScreen = useOnScreen();
  useEffect(() => {
    if (!onScreen) return;
    const read = () => void readListening();
    read();
    const t = setInterval(read, EVERY_MS);
    const off = onRadioChanges(read);
    return () => {
      clearInterval(t);
      off();
    };
  }, [onScreen]);
  return useSyncExternalStore(subscribe, current, current);
}

/** `useListening` for lists sorted by it: `settled` is what their order goes
 *  by, taken when they come on screen and when the user asks (`settle`). */
export function useSettledListening(): State & { settled: Listening | null; settle: (l: Listening) => void } {
  const onScreen = useOnScreen();
  const { latest, error } = useListening();
  const [settled, settle] = useState<Listening | null>(latest);
  const shownAt = useRef<number | null>(null);
  useEffect(() => {
    shownAt.current = onScreen ? performance.now() : null;
  }, [onScreen]);
  useEffect(() => {
    if (!latest || shownAt.current == null || latest.at < shownAt.current) return;
    shownAt.current = null;
    settle(latest);
  }, [latest]);
  return { latest, error, settled: settled ?? latest, settle };
}
