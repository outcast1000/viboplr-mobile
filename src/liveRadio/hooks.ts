// Live radio's shared state in the webview: the user's stations (kept by the
// core), playing one, what stations play now, and a station's long-press sheet.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { pickMark, playMark } from "../queue/api";
import { onSavedApplied } from "../plugins/api";
import { MENU_WAIT_MS, showMenu, waitOn } from "../ui/menu";
import { usePageActive } from "../ui/PageFrame";
import { editFavorite } from "./EditFavorite";
import { isPlaylistFile, radio, sameStation, stationOfEntry, websiteOf, type Mine, type OnAirSong, type Station } from "./api";
import { stationFailed, stationStarting } from "../telemetry";

/** The owner of the favorites among saved items (the plugin id they had). */
const OWNER = "live-radio";

// Something changed the user's stations (a star, a play, another device):
// every screen showing them reads them again.
const changeListeners = new Set<() => void>();
export function radioChanged() {
  for (const fn of changeListeners) fn();
}
export function onRadioChanges(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}
onSavedApplied((owner) => owner === OWNER && radioChanged());

// Discover's country changed: "Popular in …" follows it.
const countryListeners = new Set<() => void>();
export function countryChanged() {
  for (const fn of countryListeners) fn();
}
export function onCountryChange(fn: () => void): () => void {
  countryListeners.add(fn);
  return () => countryListeners.delete(fn);
}

/** A failure, said (feedback rule): logged with context, shown in a notice. */
export function useFail() {
  const { showNotice } = usePlayback();
  return useCallback(
    (what: string, e: unknown) => {
      console.error(`${what} failed`, e);
      showNotice({ kind: "error", text: `${what} failed: ${e instanceof Error ? e.message : String(e)}` });
    },
    [showNotice],
  );
}

/** Waits for `work`, saying `text` in a notice once it takes over 500 ms, until
 *  it is done. For work no pressed element shows as waiting. */
export function useSayWhile() {
  const { showNotice } = usePlayback();
  return useCallback(
    async <T,>(text: string, work: Promise<T>): Promise<T> => {
      const timer = setTimeout(() => showNotice({ kind: "info", text, until: work }), MENU_WAIT_MS);
      try {
        return await work;
      } finally {
        clearTimeout(timer);
      }
    },
    [showNotice],
  );
}

/** A station ready to play or keep: one whose address is a .pls / .m3u file (an
 *  opened link, an address typed in Search) gets the stream that file names. */
function useWithStream() {
  const sayWhile = useSayWhile();
  return useCallback(
    async (s: Station): Promise<Station> => (isPlaylistFile(s.url) ? sayWhile(`Opening ${s.name}…`, radio.withStream(s)) : s),
    [sayWhile],
  );
}

/** The user's favorites and recent stations: as kept at once, then fresh
 *  from the directory (at most every 10 minutes). `null` until read. */
export function useMine(): { mine: Mine | null; error: string | null } {
  const [mine, setMine] = useState<Mine | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      radio
        .mine()
        .then((m) => live && setMine(m))
        .catch((e) => {
          console.error("reading your radio stations failed", e);
          if (live) setError(String(e));
        });
    void read().then(() =>
      radio
        .refresh(false)
        .then((m) => live && setMine(m))
        // The kept stations stay on screen; they are only not fresh.
        .catch((e) => console.error("refreshing your radio stations failed", e)),
    );
    const off = onRadioChanges(() => void read());
    return () => {
      live = false;
      off();
    };
  }, []);
  return { mine, error };
}

/** The station the queue is playing, if a station plays. */
export function usePlayingStation(): Station | null {
  const p = usePlayback();
  const c = p.current;
  return useMemo(() => (c?.live ? stationOfEntry(c) : null), [c]);
}

/** Plays a station: the queue becomes it; it goes first among the recent
 *  ones and its play is counted at the directory. */
export function usePlayStation() {
  const p = usePlayback();
  const fail = useFail();
  const withStream = useWithStream();
  return useCallback(
    async (picked: Station) => {
      let s: Station;
      const mark = pickMark();
      try {
        s = await withStream(picked);
        if (playMark() !== mark) return;
      } catch (e) {
        if (playMark() === mark) fail(`Playing "${picked.name}"`, e);
        else console.error(`opening "${picked.name}" failed, after something else was played`, e);
        return;
      }
      // Registered before the player is asked, so a station that plays at
      // once is still counted (PlayerContext's notePlayback counts it).
      stationStarting();
      if (!(await p.playStations([{ title: s.name, url: s.url, imageUrl: s.image }], 0))) {
        stationFailed();
        return;
      }
      try {
        await radio.played(s);
        radioChanged();
      } catch (e) {
        fail(`Keeping "${s.name}" among your recent stations`, e);
      }
    },
    [p, fail, withStream],
  );
}

/** Star or unstar a station; says so when it fails. Resolves to whether it was done. */
export function useSetFavorite() {
  const fail = useFail();
  const withStream = useWithStream();
  return useCallback(
    async (s: Station, on: boolean): Promise<boolean> => {
      try {
        // Its playlist file can't be read now: kept with the file's address,
        // which is read again each time it plays.
        const kept = on
          ? await withStream(s).catch((e) => {
              console.error(`reading the stream address of "${s.name}" failed`, e);
              return s;
            })
          : s;
        await radio.setFavorite(kept, on);
        radioChanged();
        return true;
      } catch (e) {
        fail(on ? `Adding "${s.name}" to your favorites` : `Removing "${s.name}" from your favorites`, e);
        return false;
      }
    },
    [fail, withStream],
  );
}

/** Opens a station's website in the phone's browser; says so when it fails. */
export function useVisitWebsite() {
  const fail = useFail();
  return useCallback(
    async (s: Station) => {
      const url = websiteOf(s);
      if (!url) return;
      try {
        await openUrl(url);
      } catch (e) {
        fail(`Opening the website of "${s.name}"`, e);
      }
    },
    [fail],
  );
}

const EVERY_MS = 2 * 60 * 1000;

/** Whether the tab around a list is the one shown: the Radio page keeps the
 *  tabs it opened mounted, hidden, and those don't ask the service. */
export const TabVisible = createContext(true);

/** What these stations play now, by uuid, kept current every 2 minutes
 *  while the page is on screen; the playing station says it itself (its
 *  stream titles are newer than anything the service knows). */
export function useOnAir(stations: (Station | null | undefined)[]): (s: Station) => OnAirSong | null {
  const p = usePlayback();
  const pageActive = usePageActive();
  const tabVisible = useContext(TabVisible);
  const active = pageActive && tabVisible;
  const playing = usePlayingStation();
  const [songs, setSongs] = useState<Record<string, OnAirSong>>({});
  const uuids = useMemo(
    () => [...new Set(stations.flatMap((s) => (s?.uuid ? [s.uuid] : [])))].sort(),
    [stations],
  );
  const key = uuids.join(",");
  const asked = useRef(uuids);
  asked.current = uuids;
  useEffect(() => {
    if (!active || asked.current.length === 0) return;
    let live = true;
    const ask = () => {
      const uuids = asked.current;
      return radio
        .onAir(uuids)
        .then((s) => {
          if (!live) return;
          // A station asked for and left out isn't naming a song any more.
          setSongs((before) => {
            const next = { ...before };
            for (const u of uuids) delete next[u];
            return { ...next, ...s };
          });
        })
        .catch((e) => console.error("asking what stations play failed", e));
    };
    void ask();
    const t = setInterval(ask, EVERY_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [key, active]);
  // Paused, the stream is closed: its last title is old news, and the
  // service's word is the one to go by.
  const streamSong = p.playingIntent ? p.onAir?.song : undefined;
  return useCallback(
    (s: Station) => {
      if (streamSong && playing && sameStation(playing, s)) {
        return streamSong.artist ? { artist: streamSong.artist, title: streamSong.title, at: Date.now() } : null;
      }
      return s.uuid ? (songs[s.uuid] ?? null) : null;
    },
    [songs, playing, streamSong],
  );
}

/** Read the songs heard again when a station names another one. */
export function onHeard(fn: () => void): () => void {
  const off = listen("live-radio-heard", fn);
  return () => {
    off.then((f) => f()).catch((e) => console.error("unlisten songs heard failed", e));
  };
}

/** A station's long-press sheet: play, star or unstar, a favorite's name and
 *  note, what it played, more like this, its website and its details. Whether
 *  it is a favorite is read from the core first; `anchor` (the pressed element) shows a spinner if that is slow.
 *  `sayStar`: a star or unstar is confirmed in a notice, where the screen doesn't show it at once (Home). */
export function useStationMenu() {
  const nav = useNav();
  const play = usePlayStation();
  const setFavorite = useSetFavorite();
  const visit = useVisitWebsite();
  const fail = useFail();
  const { showNotice } = usePlayback();
  return useCallback(
    async (s: Station, opts: { playing?: boolean; sayStar?: boolean } = {}, anchor?: Element | null) => {
      const { favorite, station } = await waitOn(anchor, async () => {
        try {
          const known = await radio.stationAt(s);
          // A favorite: the user's copy, with their name and note. Known by
          // its address: the copy with the directory's details.
          const station = known.favorite || s.uuid == null ? known.station : s;
          // A copy or a row kept before websites were has none until it is
          // refreshed: the other may.
          const homepage = websiteOf(station) ?? websiteOf(known.station) ?? websiteOf(s);
          return { favorite: known.favorite, station: { ...station, homepage } };
        } catch (e) {
          console.error(`reading whether "${s.name}" is a favorite failed`, e);
          return { favorite: false, station: s };
        }
      });
      const items = [
        ...(opts.playing ? [] : [{ id: "play", label: "Play" }]),
        { id: "favorite", label: favorite ? "Remove from favorites" : "Add to favorites" },
        ...(favorite ? [{ id: "edit", label: "Edit name and note…" }] : []),
        { id: "played", label: "What it played" },
        ...(station.tags?.length ? [{ id: "similar", label: "More like this" }] : []),
        ...(websiteOf(station) ? [{ id: "website", label: "Visit website" }] : []),
        { id: "info", label: "Station info" },
      ];
      let choice: string | null = null;
      try {
        choice = await showMenu(station.name, "Live radio", items);
      } catch (e) {
        fail(`Opening the menu of "${station.name}"`, e);
        return;
      }
      if (choice === "play") await play(station);
      else if (choice === "favorite") {
        if ((await setFavorite(station, !favorite)) && opts.sayStar) {
          showNotice({ kind: "info", text: favorite ? `${station.name} is no longer in your favorites.` : `${station.name} is in your favorites.` });
        }
      }
      else if (choice === "edit") editFavorite(station);
      else if (choice === "website") await visit(station);
      else if (choice === "similar") nav.push({ kind: "radio", tab: "discover", similarTo: station });
      else if (choice === "played") nav.push({ kind: "station", station, played: true });
      else if (choice === "info") nav.push({ kind: "station", station });
    },
    [nav, play, setFavorite, visit, fail, showNotice],
  );
}

/** Whether a station is a favorite, with the copy live radio keeps of it
 *  (the directory's details), and a toggle. Null while unknown. */
export function useStationFavorite(s: Station | null): { favorite: boolean | null; known: Station | null; toggle: () => void } {
  const setFavorite = useSetFavorite();
  const [state, setState] = useState<{ url: string; favorite: boolean; known: Station } | null>(null);
  const url = s?.url ?? null;
  useEffect(() => {
    if (!s) return;
    let live = true;
    const read = () =>
      radio
        .stationAt(s)
        .then((k) => live && setState({ url: s.url, favorite: k.favorite, known: k.station }))
        .catch((e) => console.error(`reading whether "${s.name}" is a favorite failed`, e));
    void read();
    const off = onRadioChanges(() => void read());
    return () => {
      live = false;
      off();
    };
    // The station is the one at `url`; its name and logo come along.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  const current = state && state.url === url ? state : null;
  return {
    favorite: current?.favorite ?? null,
    known: current?.known ?? s,
    toggle: () => {
      if (current) void setFavorite(current.known, !current.favorite);
    },
  };
}
