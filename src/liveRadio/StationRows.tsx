import { useRef } from "react";
import { usePlayback } from "../player/PlayerContext";
import { StationArt } from "../player/StationArt";
import { StarIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import { DragHandle, type RowDrag } from "../ui/rowDrag";
import { sameStation, subtitle, type OnAirSong, type Station } from "./api";
import { listenedText, listenedTo, useListening } from "./listening";
import { usePlayStation, useSetFavorite, useStationMenu } from "./hooks";

/** Stations as rows: tap plays, the star adds or removes a favorite, a long
 *  press opens the station's sheet. A favorite's note shows under it, and how
 *  long the station was listened to; `says` is another line in their place. With
 *  `drag` (arranging the favorites) each star is a handle that moves the row. */
export function StationRows({
  stations,
  favorites,
  onAir,
  playing,
  drag,
  says,
}: {
  stations: Station[];
  /** The user's favorites, for each row's star; null while unknown (stars disabled). */
  favorites: Station[] | null;
  onAir: (s: Station) => OnAirSong | null;
  /** The station playing now, marked. */
  playing?: Station | null;
  drag?: RowDrag;
  says?: (s: Station) => string;
}) {
  const play = usePlayStation();
  const { playingIntent } = usePlayback();
  const setFavorite = useSetFavorite();
  const menu = useStationMenu();
  const listening = useListening().latest;
  const rows = useRef<HTMLUListElement>(null);
  const now = Date.now();
  return (
    <ul className="list" ref={rows}>
      {stations.map((s, i) => {
        const mine = favorites?.find((f) => sameStation(f, s));
        const starred = mine != null;
        const time = listening && listenedTo(listening.stations, s);
        const isPlaying = !!playing && sameStation(playing, s);
        return (
          <li
            key={s.id}
            className={["item-with-action", drag ? "arranging" : "", drag && drag.from != null ? "moving" : "", drag?.from === i ? "dragging" : ""].filter(Boolean).join(" ")}
            style={drag ? { transform: `translateY(${drag.offsetOf(i)}px)` } : undefined}
          >
            <button
              className={isPlaying ? "item current" : "item"}
              onClick={() => void play(s)}
              {...longPress((el) => void menu(s, { playing: isPlaying && playingIntent }, el))}
            >
              <StationArt src={s.image} className="item-art" />
              <span className="item-text">
                <span className="item-title">{s.name}</span>
                <span className="hint">{says ? says(s) : subtitle(s, onAir(s), now, mine?.note, time && listenedText(time, false))}</span>
              </span>
            </button>
            {drag ? (
              <DragHandle label={`Move ${s.name}`} drag={drag} index={i} rowHeight={() => rows.current?.children[i]?.clientHeight || 60} />
            ) : (
              <button
                className={starred ? "icon ghost star on" : "icon ghost star"}
                aria-label={starred ? `Remove ${s.name} from favorites` : `Add ${s.name} to favorites`}
                aria-pressed={starred}
                disabled={favorites == null}
                onClick={() => void setFavorite(s, !starred)}
              >
                <StarIcon size={22} filled={starred} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
