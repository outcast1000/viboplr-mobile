import { useCallback, useEffect, useRef, useState } from "react";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { StationArt } from "../player/StationArt";
import { StarIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import { SkeletonRows } from "../ui/Skeleton";
import { capitalized, describe, formatSong, formatWhen, radio, sameStation, websiteOf, type History, type OnAirSong, type Station } from "./api";
import { editFavorite } from "./EditFavorite";
import { onRadioChanges, useOnAir, usePlayingStation, usePlayStation, useSetFavorite, useVisitWebsite } from "./hooks";
import { listenedText, listenedTo, useListening } from "./listening";
import { HeardTab, usePlaySong, useSongMenu } from "./RadioPage";

/** One station: what it is, what it plays now, what it played this week,
 *  the songs heard on it and its address. Its tags open Discover on that
 *  genre. `played`: opened from "What it played", scrolled to that list. */
export function StationPage({ station: given, played }: { station: Station; played?: boolean }) {
  const nav = useNav();
  const play = usePlayStation();
  const setFavorite = useSetFavorite();
  const visit = useVisitWebsite();
  const playing = usePlayingStation();
  const playback = usePlayback();
  const [station, setStation] = useState(given);
  const [favorite, setFav] = useState<boolean | null>(null);
  const playedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (played) playedRef.current?.scrollIntoView({ block: "start" });
  }, [played]);

  useEffect(() => {
    let live = true;
    const read = () =>
      radio
        .stationAt(given)
        .then((k) => {
          if (!live) return;
          setFav(k.favorite);
          // A favorite has the user's name and note; known by its address
          // only, the user's copy has more to say.
          if (k.favorite || given.uuid == null) setStation(k.station);
        })
        .catch((e) => console.error(`reading the station "${given.name}" failed`, e));
    void read();
    // Starred or unstarred elsewhere while this page waits under another.
    const off = onRadioChanges(() => void read());
    return () => {
      live = false;
      off();
    };
  }, [given]);

  const onAir = useOnAir([station])(station);
  const listening = useListening().latest;
  const listened = listening && listenedTo(listening.stations, station);
  // Paused, or not started yet: Play is there to start it.
  const isPlaying = !!playing && sameStation(playing, station) && playback.playingIntent;
  const now = Date.now();
  // The user's copy may be from before websites were kept: the button it was
  // opened with stays, so nothing below it moves.
  const withWebsite = [station, given].find(websiteOf);

  return (
    <section>
      <div className="station-hero pad">
        <StationArt src={station.image} className="station-hero-art" />
        <h1>{station.name}</h1>
        <p className="hint">{describe(station, now)}</p>
        {favorite !== false && station.note && <p className="station-note">{station.note}</p>}
        <p className="hint on-air-line">{onAir ? `On air: ${formatSong(onAir)}` : "\u00a0"}</p>
        {/* As the line above: its place is kept until there is something to say. */}
        <p className="hint on-air-line">
          {listened ? `${listenedText(listened, false)}${listened.listens > 1 ? `, ${listened.listens} times` : ""}` : "\u00a0"}
        </p>
        <div className="actions start">
          <button onClick={() => void play(station)} disabled={isPlaying}>
            {isPlaying ? "Playing" : "Play"}
          </button>
          <button
            className="secondary"
            aria-pressed={favorite === true}
            disabled={favorite == null}
            onClick={() => void setFavorite(station, !favorite).then((done) => done && setFav(!favorite))}
          >
            <StarIcon size={18} filled={favorite === true} /> {favorite ? "Favorite" : "Add to favorites"}
          </button>
          {/* Always there, so starring or reading the favorite moves nothing. */}
          <button className="secondary" disabled={!favorite} onClick={() => editFavorite(station)}>
            Edit name and note…
          </button>
          {station.tags.length > 0 && (
            <button className="secondary" onClick={() => nav.push({ kind: "radio", tab: "discover", similarTo: station })}>
              More like this
            </button>
          )}
          {withWebsite && (
            <button className="secondary" onClick={() => void visit(withWebsite)}>
              Visit website
            </button>
          )}
        </div>
      </div>
      {station.tags.length > 0 && (
        <div className="chips wrap">
          {station.tags.map((t) => (
            <button key={t} className="chip" onClick={() => nav.push({ kind: "radio", tab: "discover", genre: t })}>
              {capitalized(t)}
            </button>
          ))}
        </div>
      )}
      <div ref={playedRef} className="scroll-target">
        <WhatItPlayed station={station} onAir={onAir} />
      </div>
      <div className="section-head">
        <h2 className="section-title">Songs you heard on it</h2>
      </div>
      <HeardTab station={station} />
      <div className="section-head">
        <h2 className="section-title">Stream address</h2>
      </div>
      <p className="hint pad station-url">{station.url}</p>
      {(station.formerUrls?.length ?? 0) > 0 && <p className="hint pad">It moved here from {station.formerUrls!.join(", ")}.</p>}
    </section>
  );
}

interface Played extends History {
  loading: boolean;
  error: string | null;
}

/** What the station played in the last 7 days, newest first, a page at a
 *  time, from the radio service (which follows about 500 stations). A song
 *  plays from the library, like a song heard. */
function WhatItPlayed({ station, onAir }: { station: Station; onAir: OnAirSong | null }) {
  const playSong = usePlaySong();
  const songMenu = useSongMenu();
  const [p, setP] = useState<Played>({ uuid: null, followed: true, plays: [], more: false, before: null, now: null, loading: true, error: null });
  const seq = useRef(0);

  const load = useCallback(
    (before: string | null) => {
      const mine = ++seq.current;
      setP((x) => ({ ...x, loading: true, error: null, ...(before ? {} : { plays: [], more: false, before: null, now: null }) }));
      radio
        .history(station, before)
        .then((h) => {
          if (mine !== seq.current) return;
          setP((x) => ({ ...h, plays: before ? [...x.plays, ...h.plays] : h.plays, loading: false, error: null }));
        })
        .catch((e) => {
          console.error(`loading what "${station.name}" played failed`, e);
          if (mine === seq.current) setP((x) => ({ ...x, loading: false, error: String(e) }));
        });
    },
    // The station is the one at its address; a refreshed copy is the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [station.url, station.uuid],
  );
  useEffect(() => load(null), [load]);

  const now = Date.now();
  const first = p.loading && p.plays.length === 0;
  const song = onAir ?? p.now;
  return (
    <>
      <div className="section-head">
        <h2 className="section-title">What it played</h2>
        <button className="link" disabled={p.loading} onClick={() => load(null)}>
          Refresh
        </button>
      </div>
      {p.plays.length > 0 && (
        <ul className="list">
          {p.plays.map((s, i) => (
            <li key={`${s.at}:${i}`}>
              <button className="item" onClick={() => void playSong(s)} {...longPress(() => void songMenu(s))}>
                <span className="item-text">
                  <span className="item-title">{s.title}</span>
                  <span className="hint">{[s.artist, s.at ? formatWhen(s.at, now) : null].filter(Boolean).join(" · ")}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {p.error ? (
        <p className="error pad">
          {p.error}{" "}
          <button className="link" onClick={() => load(p.plays.length ? p.before : null)}>
            Try again
          </button>
        </p>
      ) : first ? (
        <SkeletonRows count={6} art="none" />
      ) : p.uuid == null ? (
        <p className="hint pad">This station isn't in the Radio Browser directory, so the radio service doesn't know what it plays.</p>
      ) : !p.followed ? (
        <p className="hint pad">
          The radio service doesn't follow this station all the time, so it keeps no list of what it played
          {song ? `; on air now: ${formatSong(song)}.` : ", and the station isn't saying what it is playing."}
        </p>
      ) : p.more ? (
        // A page of jingles and show names may have no song, with more to come.
        <div className="more">
          <button className="secondary" disabled={p.loading} onClick={() => load(p.before)}>
            {p.loading ? "Loading…" : "Show more"}
          </button>
        </div>
      ) : p.plays.length === 0 ? (
        <p className="hint pad">The station didn't name any song in the last 7 days.</p>
      ) : (
        <p className="hint pad">
          <i>That's everything from the last 7 days.</i>
        </p>
      )}
    </>
  );
}
