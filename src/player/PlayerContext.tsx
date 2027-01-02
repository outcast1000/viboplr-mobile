import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { radio, stationOfEntry, websiteOf } from "../liveRadio/api";
import {
  playerControl,
  queueGet,
  queueInsert,
  queueMove,
  queuePlay,
  queuePlayAt,
  queuePlayStations,
  queueRandomize,
  queueRemove,
  queueSetMode,
  type Station,
} from "../queue/api";
import { currentIndexOf, nextMode, playNextPosition, shuffledOrder } from "../queue/rules";
import type { QueueEntry, QueueView } from "../queue/types";
import { onAir, type OnAir, type TitleVerdict } from "../utils/liveStream";
import { notePlayback } from "../telemetry";

/** The playback service's state (`player-event` of type "state"). */
export interface PlayerState {
  status: "idle" | "buffering" | "ready" | "ended";
  playing: boolean;
  playWhenReady: boolean;
  index: number;
  count: number;
  mediaId: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  positionMs: number;
  durationMs: number | null;
  repeatMode: string;
  /** The item playing now has counted as a play (in the history). */
  counted?: boolean;
  /** The item playing now is a video (shown full screen by the service). */
  video?: boolean;
  /** "Tell me about this song": looking it up, speaking over the music, or neither. */
  narration?: "off" | "looking-up" | "speaking";
  /** It does so by itself for each song. */
  radioHost?: boolean;
  /** The item is a live station; `streamTitle` is what it says is on the air,
   *  and `streamVerdict` whether that is a song. */
  live?: boolean;
  streamTitle?: string | null;
  streamVerdict?: TitleVerdict | null;
  /** When the user last started the station (unix ms); a reconnect by itself doesn't change it. */
  tunedInAt?: number | null;
  /** Only in `player_state`: the latest titles stations sent, oldest first. */
  heard?: HeardTitle[];
  /** Wall-clock ms when the service read `positionMs`. */
  at: number;
}

/** A title a station sent (the service's `LiveNow`). */
export interface HeardTitle {
  at: number;
  station: string;
  title: string;
  verdict?: TitleVerdict;
}

interface PlayerError {
  /** A station the service gave up on; `message` is its name. */
  live?: boolean;
  code: string;
  message: string;
  mediaId: string | null;
}

/** A message for the user: a failure, or something they should know. */
export interface Notice {
  kind: "error" | "info";
  text: string;
  /** A button on the notice (a plugin's "Sign in"); such a notice stays until used or dismissed. */
  action?: { label: string; run: () => void };
  /** Says what is being waited for: gone once this settles, not before. */
  until?: Promise<unknown>;
}

/** The website of the station a queue entry plays, from the user's copy of it
 *  (every station played is among the recent ones). Null when it has none, or
 *  when it can't be read: the failure to play is said either way. */
async function websiteOfEntry(key: string | null): Promise<string | null> {
  try {
    const entry = (await queueGet()).entries.find((e) => e.key === key);
    const station = entry && stationOfEntry(entry);
    return station ? websiteOf((await radio.stationAt(station)).station) : null;
  } catch (e) {
    console.error("looking up the website of a station that didn't play failed", e);
    return null;
  }
}

const EMPTY: QueueView = { entries: [], index: -1, mode: "normal", positionMs: 0, inService: false };

interface Playback {
  state: PlayerState | null;
  queue: QueueView;
  currentIndex: number;
  current: QueueEntry | null;
  /** What to show and look up for `current`: the song a station is playing. */
  onAir: OnAir | null;
  positionMs: number;
  durationMs: number;
  /** Shows Pause (playing or about to); false shows Play. */
  playingIntent: boolean;
  loading: boolean;
  notice: Notice | null;
  clearNotice: () => void;
  /** Show a message above the mini player (errors stay until dismissed). */
  showNotice: (n: Notice) => void;
  /** `startMs`: into the start track (continuing where another device paused). */
  play: (trackIds: number[], startIndex: number, startMs?: number) => Promise<void>;
  /** Resolves to whether the station started (a failure shows a notice). */
  playStations: (stations: Station[], startIndex: number) => Promise<boolean>;
  playNext: (trackIds: number[]) => Promise<void>;
  addToQueue: (trackIds: number[]) => Promise<void>;
  remove: (keys: string[]) => Promise<void>;
  move: (from: number, to: number) => Promise<void>;
  playAt: (key: string) => Promise<void>;
  cycleMode: () => Promise<void>;
  shuffle: () => Promise<void>;
  control: (action: string, positionMs?: number) => Promise<void>;
  /** Tell about each song by itself; `state.radioHost` follows. */
  setRadioHost: (enabled: boolean) => Promise<void>;
}

const Ctx = createContext<Playback | null>(null);

/** The service owns playback; this follows it. On start and whenever the
 *  webview comes back to the foreground it reads the service's state and the
 *  queue again: events sent while the webview was paused are missed. */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PlayerState | null>(null);
  const [queue, setQueue] = useState<QueueView>(EMPTY);
  const [notice, putNotice] = useState<Notice | null>(null);
  // Counts what was said since, so a notice that waited for an answer isn't
  // shown over something newer.
  const said = useRef(0);
  const setNotice = useCallback((n: Notice | null) => {
    said.current++;
    putNotice(n);
  }, []);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const catchUp = () => {
      queueGet()
        .then(setQueue)
        .catch((e) => console.error("queue_get failed", e));
      invoke<PlayerState>("player_state")
        .then(setState)
        .catch((e) => console.error("player_state failed", e));
      // Plays that counted while the webview was paused go into the history.
      invoke<number>("plays_drain").catch((e) => console.error("plays_drain failed", e));
    };
    catchUp();
    // The station may be off the air for good, or its address changed: its
    // website says. Looked up first, so the notice comes once, complete.
    const stationError = async ({ message, mediaId }: PlayerError) => {
      const name = message || "the station";
      const at = ++said.current;
      const website = await websiteOfEntry(mediaId);
      // The user started something else meanwhile, or a newer notice is up.
      if (said.current !== at) return;
      const visit = () =>
        openUrl(website!).catch((e) => {
          console.error(`opening the website of "${name}" failed`, e);
          setNotice({ kind: "error", text: `Opening the website of "${name}" failed: ${e instanceof Error ? e.message : String(e)}` });
        });
      setNotice({
        kind: "error",
        text: `Couldn't connect to ${name}. It may be off the air.`,
        action: website ? { label: "Visit website", run: () => void visit() } : undefined,
      });
    };
    const offPlayer = listen<
      | (PlayerState & { type: "state" })
      | (PlayerError & { type: "error" })
      | { type: "warning"; message: string; mediaId: string | null }
      | { type: "played" }
      | (HeardTitle & { type: "heard" })
    >("player-event", (e) => {
      if (e.payload.type === "state") {
        setState(e.payload);
      } else if (e.payload.type === "error") {
        console.error("playback error", e.payload);
        if (e.payload.live) void stationError(e.payload);
        else setNotice({ kind: "error", text: `Couldn't play a track (${e.payload.message}); skipped it.` });
      } else if (e.payload.type === "warning") {
        // It plays on, but not as it should (a video without its sound).
        console.error("playback warning", e.payload);
        setNotice({ kind: "error", text: `${e.payload.message}.` });
      }
    });
    const offQueue = listen<QueueView>("queue-changed", (e) => setQueue(e.payload));
    const onVisible = () => document.visibilityState === "visible" && catchUp();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      for (const off of [offPlayer, offQueue]) off.then((f) => f()).catch((e) => console.error("unlisten failed", e));
    };
  }, []);

  // Confirmations ("Plays next") fade on their own; errors stay until dismissed.
  useEffect(() => {
    if (notice?.until) {
      const gone = () => putNotice((n) => (n === notice ? null : n));
      notice.until.then(gone, gone); // whoever started it says what failed
      return;
    }
    if (notice?.kind !== "info" || notice.action) return;
    const id = window.setTimeout(() => putNotice((n) => (n === notice ? null : n)), 3000);
    return () => window.clearTimeout(id);
  }, [notice]);

  // Position ticks only while playing and visible; computed from the last report.
  useEffect(() => {
    if (!state?.playing) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [state?.playing]);

  const currentIndex = currentIndexOf(queue, state);
  const current = currentIndex >= 0 ? queue.entries[currentIndex] : null;
  const live = queue.inService && !!state && state.count > 0;
  const positionMs = live && state
    ? state.positionMs + (state.playing ? Math.max(0, now - state.at) : 0)
    : queue.positionMs;
  const durationMs = (live ? state?.durationMs : null) ?? (current?.durationSecs ?? 0) * 1000;
  const playingIntent = live && !!state && state.playWhenReady && state.status !== "ended";
  const loading = live && !!state && state.status === "buffering" && state.playWhenReady;

  // Usage data: a station started from a screen counts once it plays.
  const playingNow = live && state?.playing && current && state.mediaId === current.key ? (current.live ? "station" : "song") : null;
  useEffect(() => notePlayback(playingNow), [playingNow]);

  const streamTitle = live && state?.mediaId === current?.key ? (state?.streamTitle ?? null) : null;
  // By its text: each state brings a new object, and what is on the air only
  // changes when this does.
  const verdict = streamTitle != null && state?.streamVerdict ? JSON.stringify(state.streamVerdict) : null;
  const air = useMemo(
    () => (current ? onAir(current, streamTitle, verdict ? (JSON.parse(verdict) as TitleVerdict) : null) : null),
    [current, streamTitle, verdict],
  );

  /** Runs an action; a failure becomes a visible notice (feedback rule). */
  const attempt = useCallback(async (what: string, f: () => Promise<unknown>): Promise<boolean> => {
    setNotice(null);
    try {
      await f();
      return true;
    } catch (e) {
      console.error(`${what} failed`, e);
      setNotice({ kind: "error", text: String(e) });
      return false;
    }
  }, []);
  const run = useCallback(
    async (what: string, f: () => Promise<unknown>): Promise<void> => {
      await attempt(what, f);
    },
    [attempt],
  );

  const value = useMemo<Playback>(() => {
    const apply = (v: QueueView) => setQueue(v);
    return {
      state,
      queue,
      currentIndex,
      current,
      onAir: air,
      positionMs: Math.min(positionMs, durationMs || positionMs),
      durationMs,
      playingIntent,
      loading,
      notice,
      clearNotice: () => putNotice(null),
      showNotice: (n: Notice) => setNotice(n),
      play: (ids, start, startMs) =>
        run("queue_play", async () => {
          const r = await queuePlay(ids, start, startMs);
          apply(r.view);
          if (r.leftOut > 0) {
            setNotice({ kind: "info", text: `The queue holds ${r.view.entries.length} tracks; ${r.leftOut} were left out.` });
          }
        }),
      playStations: (stations, start) => attempt("queue_play_stations", async () => apply(await queuePlayStations(stations, start))),
      playNext: (ids) =>
        run("queue_insert", async () => {
          apply(await queueInsert(ids, playNextPosition(currentIndex)));
          setNotice({ kind: "info", text: ids.length === 1 ? "Plays next" : `${ids.length} tracks play next` });
        }),
      addToQueue: (ids) =>
        run("queue_insert", async () => {
          apply(await queueInsert(ids));
          setNotice({ kind: "info", text: ids.length === 1 ? "Added to the queue" : `${ids.length} tracks added to the queue` });
        }),
      remove: (keys) => run("queue_remove", async () => apply(await queueRemove(keys))),
      move: (from, to) => run("queue_move", async () => apply(await queueMove(from, to))),
      playAt: (key) => run("queue_play_at", () => queuePlayAt(key)),
      cycleMode: () => run("queue_set_mode", async () => apply(await queueSetMode(nextMode(queue.mode)))),
      shuffle: () =>
        run("queue_randomize", async () => {
          const order = shuffledOrder(queue.entries.length, currentIndex);
          if (order) apply(await queueRandomize(order));
        }),
      control: (action, pos) => run(`player_control ${action}`, () => playerControl(action, pos)),
      setRadioHost: (enabled) => run("player_set_radio_host", () => invoke("player_set_radio_host", { enabled })),
    };
  }, [state, queue, currentIndex, current, air, positionMs, durationMs, playingIntent, loading, notice, run, attempt]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Holds playback still for a page another one covers: it doesn't redraw every
 *  second while hidden, and catches up when it is back on screen. */
export function PlaybackFreeze({ frozen, children }: { frozen: boolean; children: ReactNode }) {
  const now = usePlayback();
  const held = useRef(now);
  if (!frozen) held.current = now;
  return <Ctx.Provider value={held.current}>{children}</Ctx.Provider>;
}

export function usePlayback(): Playback {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePlayback outside PlayerProvider");
  return v;
}
