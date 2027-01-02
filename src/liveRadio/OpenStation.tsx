// A station opened from outside the app (#30): a `viboplr://station` link or a
// `.pls` / `.m3u` file. Anyone can send one, so a native sheet asks first:
// until the user picks Play nothing plays, the queue stays as it is and the
// address itself isn't contacted. Only the station directory is asked, for the
// name and logo.

import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { pickMark, playMark } from "../queue/api";
import { showMenu } from "../ui/menu";
import { parseStationLink } from "../utils/appLinks";
import { differentStations, stationAddresses, stationHost, type StationAddress } from "../utils/stationOpen";
import { radio, stationAtAddress, type Opened, type Station, type StationFile } from "./api";
import { useFail, usePlayStation, useSayWhile } from "./hooks";

/** How long the directory may take to name a station before it is offered
 *  under the name it came with. */
const IDENTIFY_MS = 3000;
/** Stations of one file the sheet lists. */
export const MAX_LISTED = 20;

/** Why a file can't be opened. */
const FILE_PROBLEMS: Record<Exclude<StationFile["kind"], "stations">, string> = {
  playlist: "That file is a list of songs. Vibo plays radio stations from .pls and .m3u files, not song lists.",
  hls: "Vibo can't open .m3u8 files. It plays radio stations from .pls and .m3u files.",
  tooLarge: "That file is too large to be a radio station.",
  unreadable: "Couldn't read that file. Try saving it to the phone and opening it from there.",
};

/** What was opened, as the stations to offer or the reason there are none. */
export function stationsIn(opened: Exclude<Opened, { kind: "reading" }>): StationAddress[] | string {
  if (opened.kind === "link") {
    const address = parseStationLink(opened.link);
    return address ? [address] : "That link has no valid station address.";
  }
  const { file } = opened;
  if (file.kind !== "stations") return FILE_PROBLEMS[file.kind];
  const stations = differentStations(stationAddresses(file.entries));
  return stations.length > 0 ? stations : "Couldn't find a radio stream in that file.";
}

/** The station at an address: the user's own copy or the directory's entry,
 *  else (or when the directory is slow or can't be reached) the name given. */
export async function identified(address: StationAddress, waitMs = IDENTIFY_MS): Promise<Station> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const known = await Promise.race([
    radio.identify(address.url).catch((e) => {
      console.error("looking up an opened station failed", e);
      return null;
    }),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    }),
  ]);
  clearTimeout(timer);
  return known ?? stationAtAddress(address);
}

/** Takes what the app was opened with and asks about it. Mounted once, by the
 *  shell. The newest one wins. */
export function OpenStationHost() {
  const nav = useNav();
  const { showNotice } = usePlayback();
  const play = usePlayStation();
  const sayWhile = useSayWhile();
  const fail = useFail();
  const newest = useRef(0);
  const fileRead = useRef<() => void>(() => {});

  const open = async (opened: Opened) => {
    const mine = ++newest.current;
    const superseded = () => newest.current !== mine;
    fileRead.current();
    if (opened.kind === "reading") {
      await sayWhile("Opening the file…", new Promise<void>((resolve) => (fileRead.current = resolve)));
      return;
    }
    const stations = stationsIn(opened);
    if (typeof stations === "string") {
      showNotice({ kind: "error", text: stations });
      return;
    }
    const identify = (address: StationAddress) => sayWhile("Opening the station…", identified(address));
    if (stations.length === 1) {
      const station = await identify(stations[0]);
      if (superseded()) return;
      const host = stationHost(station.url);
      const choice = await showMenu(station.name, host === station.name ? "Live radio" : host, [
        { id: "play", label: "Play" },
        { id: "info", label: "Station info" },
      ]);
      if (choice === "play") await play(station);
      else if (choice === "info") nav.push({ kind: "station", station });
      return;
    }
    const listed = stations.slice(0, MAX_LISTED);
    const more = stations.length > MAX_LISTED ? `The first ${MAX_LISTED} stations in this file` : `${stations.length} stations in this file`;
    const choice = await showMenu(
      "Play a station",
      more,
      listed.map((s, i) => ({ id: String(i), label: s.name ?? stationHost(s.url) })),
    );
    if (choice == null) return;
    const mark = pickMark();
    const station = await identify(listed[Number(choice)]);
    if (!superseded() && playMark() === mark) await play(station);
  };
  // The listener below outlives a render; what it calls doesn't.
  const latest = useRef(open);
  latest.current = open;

  useEffect(() => {
    const take = () =>
      radio
        .opened()
        .then((opened) => opened && latest.current(opened))
        .catch((e) => fail("Opening the station", e));
    // Listening first: nothing that arrives in between is missed.
    const off = listen("live-radio-opened", take);
    off.catch((e) => console.error("listening for opened stations failed", e)).then(take);
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten live-radio-opened failed", e));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
