import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { formatDuration } from "../library/api";
import { EntryArt } from "./StationArt";
import { InlineVideo } from "./InlineVideo";
import { usePageActive } from "../ui/PageFrame";
import { usePlayback } from "./PlayerContext";
import { CheckIcon, HeartIcon, HeartOffIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon, StarIcon, TellIcon } from "../ui/icons";
import { useNav } from "../nav";
import { useMenus } from "../library/menus";
import { useSongMenu } from "../liveRadio/RadioPage";
import { longPress } from "../ui/menu";
import { usePlayingStation, useStationFavorite } from "../liveRadio/hooks";
import { setTrackLikeState, useTrackLikeState } from "../likes/api";
import { countThresholdSecs } from "../queue/rules";
import { InfoTabs, TitleLine } from "../info/InfoTabs";
import { NowPlayingLines } from "../info/NowPlayingLines";
import type { InfoEntity } from "../types/informationTypes";
import { CueOverlay } from "../cues/CueOverlay";
import { CueClipOverlay } from "../cues/CueClipOverlay";
import { useCueSheet } from "../cues/useCueSheet";
import { cueTimingNote } from "../utils/cueSheet";
import { usePositionFeed } from "../playback/usePositionFeed";
import { useWaveform } from "../waveform/useWaveform";
import { WaveformSeekBar } from "../waveform/WaveformSeekBar";

/** The user hid the cue cards / clip (kept across songs and restarts). */
const CUES_HIDDEN_KEY = "vibo.nowPlaying.cuesHidden";

function readCuesHidden(): boolean {
  try {
    return localStorage.getItem(CUES_HIDDEN_KEY) === "1";
  } catch (e) {
    console.error("reading the cue cards setting failed", e);
    return false;
  }
}

const MODE_LABEL = { normal: "Repeat off", "repeat-all": "Repeat all", "repeat-one": "Repeat one" } as const;

/** The full player, opened from the mini player. Back closes it; playback goes on. */
export function NowPlaying({ onOpenQueue, onClose }: { onOpenQueue: () => void; onClose: () => void }) {
  const p = usePlayback();
  // False while the queue covers this page: the video and the cue clock stop.
  const onScreen = usePageActive();
  // While the thumb is held the bar shows where it is, not where playback is.
  const [dragMs, setDragMs] = useState<number | null>(null);
  // A station is never the song: what it says is on the air is, when it says.
  const station = p.current?.live === true;
  // A station's own controls: its star, and its page.
  const nav = useNav();
  const menus = useMenus();
  const songMenu = useSongMenu();
  const playingStation = usePlayingStation();
  const stationFav = useStationFavorite(playingStation);
  const song = p.onAir?.song ?? null;
  const liked = useTrackLikeState(song);
  // The song's information (lyrics, the plugins' tabs). The length is what
  // was measured when known: it tells one recording from another.
  const measuredSecs = p.durationMs > 0 ? Math.round(p.durationMs / 1000) : null;
  const entity = useMemo<InfoEntity | null>(() => {
    const c = song;
    if (!c) return null;
    const e: InfoEntity = { kind: "track", name: c.title, id: p.current?.trackId ?? 0 };
    if (c.artist) e.artistName = c.artist;
    if (c.album) e.albumTitle = c.album;
    const secs = measuredSecs ?? c.durationSecs;
    if (secs) e.durationSecs = secs;
    return e;
  }, [song, p.current, measuredSecs]);
  // The song as plugins receive it (desktop QueueTrack).
  const pluginTrack = useMemo(
    () =>
      song ? { title: song.title, artist_name: song.artist, album_title: song.album, duration_secs: song.durationSecs } : null,
    [song],
  );
  const [liking, setLiking] = useState(false);
  const isVideo = p.state?.video === true && p.state.mediaId === p.current?.key;
  // The song's cue sheet (a plugin saved it, e.g. Community's import), over the art.
  const cueSheet = useCueSheet(p.current && !station ? { title: p.current.title, artist: p.current.artist } : null);
  const cues = cueSheet?.sheet.cues ?? [];
  const [cuesHidden, setCuesHidden] = useState(readCuesHidden);
  const showCues = cues.length > 0 && !cuesHidden && !isVideo;
  const toggleCues = () => {
    const next = !cuesHidden;
    setCuesHidden(next);
    try {
      localStorage.setItem(CUES_HIDDEN_KEY, next ? "1" : "0");
    } catch (e) {
      console.error("saving the cue cards setting failed", e);
    }
  };
  // The service's clock, for the cues (they move with the song between renders).
  const live = !!p.state && !!p.current && p.state.mediaId === p.current.key;
  usePositionFeed(
    live ? { positionMs: p.state!.positionMs, at: p.state!.at, playing: p.state!.playing } : { positionMs: p.positionMs, at: 0, playing: false },
    showCues && onScreen,
  );
  // A waveform someone shared (Community), for the seek bar.
  const peaks = useWaveform(
    p.current && !station
      ? {
          trackId: p.current.trackId,
          title: p.current.title,
          artist: p.current.artist,
          album: p.current.album,
          durationSecs: p.current.durationSecs ?? measuredSecs,
          isVideo,
        }
      : null,
  );
  if (!p.current || !p.onAir) {
    return <p className="hint">Nothing is playing.</p>;
  }
  const shown = dragMs ?? p.positionMs;
  const counted = p.state?.counted === true && p.state.mediaId === p.current.key;
  const threshold = countThresholdSecs(p.durationMs > 0 ? p.durationMs / 1000 : p.current.durationSecs);
  const markPct = threshold != null && p.durationMs > 0 ? (threshold * 1000 * 100) / p.durationMs : null;
  const narration = p.state?.narration ?? "off";
  const watch = () =>
    invoke("player_show_video").catch((e) => {
      console.error("player_show_video failed", e);
      p.showNotice({ kind: "error", text: `Showing the video failed: ${String(e)}` });
    });
  // The title's long press: the song's sheet, or the smaller one of a song on a station.
  const openMenu = (el: Element) => {
    if (!song || !p.current) return;
    if (station) void songMenu({ title: song.title, artist: song.artist ?? "" });
    else void menus.track({ ...song, trackId: p.current.trackId }, el, { locate: true });
  };
  const commit = () => {
    if (dragMs == null) return;
    void p.control("seek", dragMs);
    setDragMs(null);
  };

  return (
    <section className="now">
      <div className="now-head">
        <button className="icon ghost" aria-label="Close Now Playing" onClick={onClose}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 9l7 7 7-7" />
          </svg>
        </button>
      </div>
      {isVideo ? (
        <>
          {onScreen && <InlineVideo />}
          <button className="secondary watch" onClick={() => void watch()}>
            Full screen
          </button>
        </>
      ) : (
        <div className="now-stage">
          <EntryArt entry={p.current} px={1024} previewPx={128} className="now-art" />
          {showCues && cueSheet?.sheet.mode === "clip" && (
            <CueClipOverlay
              key={`${p.current.key}:${cueSheet.updatedAt}`}
              cues={cues}
              beats={cueSheet.sheet.beats}
              camera={cueSheet.sheet.camera}
              playing={p.state?.playing === true && live && onScreen}
              author={cueSheet.author}
              timingNote={cueTimingNote(cueSheet.durationSecs, p.current.durationSecs)}
            />
          )}
          {showCues && cueSheet?.sheet.mode !== "clip" && (
            <CueOverlay
              key={p.current.key}
              cues={cues}
              author={cueSheet?.author}
              timingNote={cueTimingNote(cueSheet?.durationSecs, p.current.durationSecs)}
            />
          )}
        </div>
      )}
      <div className="now-title-row">
        <div className="now-text">
          <div {...(song ? longPress(openMenu) : {})}>
            <h2>{p.onAir.title}</h2>
            <p className="hint">{p.onAir.subtitle}</p>
          </div>
          {/* Holds its line while the plugins answer, so the controls don't jump. */}
          {song && (
            <div className="now-title-line">
              <TitleLine entity={entity} />
            </div>
          )}
          <NowPlayingLines track={pluginTrack} />
        </div>
        {song && (
          <button
            className={liked === 1 ? "icon ghost heart on" : liked === -1 ? "icon ghost heart disliked" : "icon ghost heart"}
            aria-label={liked === 1 ? "Remove from Liked songs" : liked === -1 ? "Disliked. Remove the dislike" : "Add to Liked songs"}
            aria-pressed={liked === 1}
            disabled={liked == null || liking}
            onClick={() => {
              setLiking(true);
              // A disliked song's heart takes the dislike away; it doesn't turn it into a like.
              setTrackLikeState(song, liked === 0 ? 1 : 0)
                .catch((e) => {
                  console.error(`liking "${song.title}" failed`, e);
                  p.showNotice({ kind: "error", text: `Saving the like failed: ${String(e)}` });
                })
                .finally(() => setLiking(false));
            }}
          >
            {liked === -1 ? <HeartOffIcon size={28} /> : <HeartIcon size={28} filled={liked === 1} />}
          </button>
        )}
      </div>
      {station ? (
        <p className="live-line" role="status">
          <span className={p.state?.playing ? "live-badge on" : "live-badge"}>LIVE</span>
          <span className="hint">{p.loading ? "Connecting…" : p.playingIntent ? "" : "Play joins the station live"}</span>
        </p>
      ) : (
        <>
          <div className={peaks ? "seek-wrap seek-wave" : "seek-wrap"}>
            {peaks && (
              <WaveformSeekBar
                peaks={peaks}
                progress={p.durationMs > 0 ? Math.min(1, p.positionMs / p.durationMs) : 0}
                hoverPct={dragMs != null && p.durationMs > 0 ? Math.min(1, dragMs / p.durationMs) : null}
              />
            )}
          <input
            className="seek"
            type="range"
            min={0}
            max={Math.max(1, p.durationMs)}
            step={1000}
            value={Math.min(shown, Math.max(1, p.durationMs))}
            disabled={p.durationMs <= 0}
            aria-label="Position"
            onChange={(e) => setDragMs(Number(e.currentTarget.value))}
            onPointerUp={commit}
            onKeyUp={commit}
          />
            {markPct != null && !counted && <span className="count-mark" style={{ left: `${markPct}%` }} title="The play counts here" />}
          </div>
          <div className="now-times hint">
            <span>{formatDuration(shown / 1000) || "0:00"}</span>
            <span>{p.loading ? "Loading…" : formatDuration(p.durationMs / 1000)}</span>
          </div>
        </>
      )}
      <div className="now-controls">
        <button className="icon ghost" aria-label="Previous" onClick={() => void p.control("previous")}>
          <PrevIcon size={28} />
        </button>
        <button className="icon big" aria-label={p.playingIntent ? "Pause" : "Play"} onClick={() => void p.control("toggle")}>
          {p.playingIntent ? <PauseIcon size={30} /> : <PlayIcon size={30} />}
        </button>
        <button className="icon ghost" aria-label="Next" onClick={() => void p.control("next")}>
          <NextIcon size={28} />
        </button>
      </div>
      {counted && (
        <span className="counted" role="status">
          <CheckIcon size={16} />
          Counted · in your history
        </span>
      )}
      {/* The voice is the service's (Narrator.kt): it goes on with the screen off. */}
      {song && !isVideo && (
        <button className={narration === "off" ? "secondary now-tell" : "now-tell"} onClick={() => void p.control("tell")}>
          <TellIcon size={18} />
          <span role="status">
            {narration === "looking-up" ? "Looking it up… Tap to stop" : narration === "speaking" ? "Stop talking" : "Tell me about this song"}
          </span>
        </button>
      )}
      <div className="now-actions">
        <button
          className={p.queue.mode === "normal" ? "secondary" : ""}
          aria-label={MODE_LABEL[p.queue.mode]}
          disabled={station}
          onClick={() => void p.cycleMode()}
        >
          {MODE_LABEL[p.queue.mode]}
        </button>
        {playingStation ? (
          <>
            <button
              className={stationFav.favorite ? "" : "secondary"}
              aria-pressed={stationFav.favorite === true}
              disabled={stationFav.favorite == null}
              onClick={stationFav.toggle}
            >
              <StarIcon size={18} filled={stationFav.favorite === true} /> Favorite
            </button>
            <button className="secondary" onClick={() => stationFav.known && nav.push({ kind: "station", station: stationFav.known })}>
              Station info
            </button>
          </>
        ) : (
          <button className="secondary" disabled={p.queue.entries.length < 2} onClick={() => void p.shuffle()}>
            Shuffle
          </button>
        )}
        <button className="secondary" onClick={onOpenQueue}>
          Queue · {p.currentIndex + 1}/{p.queue.entries.length}
        </button>
        {!isVideo && (
          <button
            className={p.state?.radioHost ? "" : "secondary"}
            aria-pressed={p.state?.radioHost === true}
            disabled={!p.state}
            onClick={() => void p.setRadioHost(!p.state?.radioHost)}
          >
            Radio host
          </button>
        )}
        {cues.length > 0 && !isVideo && (
          <button className={cuesHidden ? "secondary" : ""} aria-pressed={!cuesHidden} onClick={toggleCues}>
            {cueSheet?.sheet.mode === "clip" ? "Clip" : "Cue cards"}
          </button>
        )}
      </div>
      <InfoTabs entity={entity} livePositionSecs={station ? undefined : p.positionMs / 1000} />
    </section>
  );
}
