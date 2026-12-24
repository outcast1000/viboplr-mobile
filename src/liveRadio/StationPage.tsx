import { useEffect, useState } from "react";
import { useNav } from "../nav";
import { StationArt } from "../player/StationArt";
import { StarIcon } from "../ui/icons";
import { capitalized, describe, formatSong, radio, sameStation, type Station } from "./api";
import { useOnAir, usePlayingStation, usePlayStation, useSetFavorite } from "./hooks";
import { HeardTab } from "./RadioPage";

/** One station: what it is, what it plays now, its address, and the songs
 *  heard on it. Its tags open Discover on that genre. */
export function StationPage({ station: given }: { station: Station }) {
  const nav = useNav();
  const play = usePlayStation();
  const setFavorite = useSetFavorite();
  const playing = usePlayingStation();
  const [station, setStation] = useState(given);
  const [favorite, setFav] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    const read = () =>
      radio
        .stationAt(given.url, given.name, given.image)
        .then((k) => {
          if (!live) return;
          setFav(k.favorite);
          // Known by its address only: the user's copy has more to say.
          if (given.uuid == null) setStation(k.station);
        })
        .catch((e) => console.error(`reading the station "${given.name}" failed`, e));
    void read();
    return () => {
      live = false;
    };
  }, [given]);

  const onAir = useOnAir([station])(station);
  const isPlaying = !!playing && sameStation(playing, station);
  const now = Date.now();

  return (
    <section>
      <div className="station-hero pad">
        <StationArt src={station.image} className="station-hero-art" />
        <h1>{station.name}</h1>
        <p className="hint">{describe(station, now)}</p>
        <p className="hint on-air-line">{onAir ? `On air: ${formatSong(onAir)}` : "\u00a0"}</p>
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
          {station.tags.length > 0 && (
            <button className="secondary" onClick={() => nav.push({ kind: "radio", tab: "discover", similarTo: station })}>
              More like this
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
      <div className="section-head">
        <h2 className="section-title">Stream address</h2>
      </div>
      <p className="hint pad station-url">{station.url}</p>
      {(station.formerUrls?.length ?? 0) > 0 && <p className="hint pad">It moved here from {station.formerUrls!.join(", ")}.</p>}
      <div className="section-head">
        <h2 className="section-title">Songs heard on it</h2>
      </div>
      <HeardTab station={station} />
    </section>
  );
}
