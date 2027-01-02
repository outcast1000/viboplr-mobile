import { createContext, useContext } from "react";
import type { Album, Artist, Entity, MediaType, Tag } from "./library/api";
import type { RadioTab, Station } from "./liveRadio/api";

/** Settings' areas, each a sub-page of the index (src/settings/Settings.tsx). */
export type SettingsSection = "servers" | "playback" | "downloads" | "plugins" | "accounts" | "about";

/** A page pushed over a tab. The system back gesture pops it. */
export type Page =
  | { kind: "album"; album: Album }
  | { kind: "artist"; artist: Artist }
  | { kind: "tag"; tag: Tag }
  | { kind: "browse"; title: string; entity: Entity; mediaType?: MediaType; sort?: string; sortDir?: "asc" | "desc" }
  | { kind: "search"; query?: string }
  | { kind: "history" }
  | { kind: "liked" }
  | { kind: "downloads" }
  /** Settings: its index, or one area's sub-page. */
  | { kind: "settings"; section?: SettingsSection }
  | { kind: "pluginSettings"; pluginId: string }
  /** One plugin's account (Settings > Accounts, #12). */
  | { kind: "account"; pluginId: string }
  /** Live radio (src/liveRadio/): its Home, On air (searching `query`, when
   *  given), Discover (a genre, or stations like one, when given) and the
   *  songs heard. */
  | { kind: "radio"; tab?: RadioTab; query?: string; genre?: string; similarTo?: Station }
  /** One station's details and the songs it played (`played`: scrolled to them). */
  | { kind: "station"; station: Station; played?: boolean }
  | { kind: "nowPlaying" }
  | { kind: "queue" };

export interface Nav {
  push: (p: Page) => void;
  /** Close the top page, as the back gesture does. */
  back: () => void;
}

export const NavContext = createContext<Nav | null>(null);

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("useNav outside NavContext");
  return nav;
}
