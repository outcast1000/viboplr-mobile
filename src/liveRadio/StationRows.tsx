import { usePlayback } from "../player/PlayerContext";
import { StationArt } from "../player/StationArt";
import { StarIcon } from "../ui/icons";
import { longPress } from "../ui/menu";
import { sameStation, subtitle, type OnAirSong, type Station } from "./api";
import { usePlayStation, useSetFavorite, useStationMenu } from "./hooks";

/** Stations as rows: tap plays, the star adds or removes a favorite, a long
 *  press opens the station's sheet. */
export function StationRows({
  stations,
  favorites,
  onAir,
  playing,
}: {
  stations: Station[];
  /** The user's favorites, for each row's star; null while unknown (stars disabled). */
  favorites: Station[] | null;
  onAir: (s: Station) => OnAirSong | null;
  /** The station playing now, marked. */
  playing?: Station | null;
}) {
  const play = usePlayStation();
  const { playingIntent } = usePlayback();
  const setFavorite = useSetFavorite();
  const menu = useStationMenu();
  const now = Date.now();
  return (
    <ul className="list">
      {stations.map((s) => {
        const starred = favorites?.some((f) => sameStation(f, s)) ?? false;
        const isPlaying = !!playing && sameStation(playing, s);
        return (
          <li key={s.id} className="item-with-action">
            <button
              className={isPlaying ? "item current" : "item"}
              onClick={() => void play(s)}
              {...longPress((el) => void menu(s, { playing: isPlaying && playingIntent }, el))}
            >
              <StationArt src={s.image} className="item-art" />
              <span className="item-text">
                <span className="item-title">{s.name}</span>
                <span className="hint">{subtitle(s, onAir(s), now)}</span>
              </span>
            </button>
            <button
              className={starred ? "icon ghost star on" : "icon ghost star"}
              aria-label={starred ? `Remove ${s.name} from favorites` : `Add ${s.name} to favorites`}
              aria-pressed={starred}
              disabled={favorites == null}
              onClick={() => void setFavorite(s, !starred)}
            >
              <StarIcon size={22} filled={starred} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
