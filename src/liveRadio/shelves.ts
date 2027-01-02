// What Home's two live radio shelves show (#32), as plain functions. It is
// settled when Home opens or is returned to: until then a star, an unstar, a
// play or a change from another device moves nothing (#9), and a station is
// never on both shelves. Fresh answers change what is shown in place.

import { sameStation, type Shelves, type Station } from "./api";

/** A shelf's request: under way, and why the last one failed. */
export interface Ask {
  asking: boolean;
  error: string | null;
}

export interface ShelvesView extends Shelves {
  /** What the core keeps has been read. */
  read: boolean;
  /** Fresh suggestions came at least once, so an empty shelf is really empty. */
  answered: boolean;
  /** The user's stations changed since this was settled. */
  changed: boolean;
  favoritesAsk: Ask;
  suggestedAsk: Ask;
}

const QUIET: Ask = { asking: false, error: null };
export const UNREAD: ShelvesView = { favorites: [], suggested: [], read: false, answered: false, changed: false, favoritesAsk: QUIET, suggestedAsk: QUIET };

const without = (list: Station[], mine: Station[]) => list.filter((s) => !mine.some((m) => sameStation(m, s)));

/** Home opens: everything as kept. */
export function opened(v: ShelvesView, kept: Shelves): ShelvesView {
  return {
    ...v,
    read: true,
    changed: false,
    favorites: kept.favorites,
    // Nothing kept (writing it failed): what was shown, less what is a favorite now.
    suggested: kept.suggested.length > 0 ? kept.suggested : without(v.suggested, kept.favorites),
  };
}

/** The user's stations changed with Home on screen. */
export const changed = (v: ShelvesView): ShelvesView => ({ ...v, changed: true });

/** The favorites shown, each as `list` has it now: a new name, note, logo or
 *  today's numbers. None is added, moved or taken away. Found by its address
 *  only where no other one shown is that station: two favorites can be copies
 *  of one stream. */
function inPlace(shown: Station[], list: Station[]): Station[] {
  const taken = new Set(shown.map((s) => s.id));
  return shown.map((s) => {
    const now = list.find((f) => f.id === s.id) ?? list.find((f) => !taken.has(f.id) && sameStation(f, s));
    if (now) taken.add(now.id);
    return now ?? s;
  });
}

/** ...and what is kept after that change. */
export const edited = (v: ShelvesView, kept: Shelves): ShelvesView =>
  v.read ? { ...v, favorites: inPlace(v.favorites, kept.favorites) } : opened(v, kept);

export const asking = (v: ShelvesView, shelf: "favorites" | "suggested"): ShelvesView =>
  shelf === "favorites" ? { ...v, favoritesAsk: { ...v.favoritesAsk, asking: true } } : { ...v, suggestedAsk: { ...v.suggestedAsk, asking: true } };

/** A shelf's request failed: what it shows stays. */
export const failed = (v: ShelvesView, shelf: "favorites" | "suggested", error: string): ShelvesView =>
  shelf === "favorites" ? { ...v, favoritesAsk: { asking: false, error } } : { ...v, suggestedAsk: { asking: false, error } };

/** The favorites, fresh from the directory. */
export const favoritesCame = (v: ShelvesView, favorites: Station[]): ShelvesView => ({
  ...v,
  favorites: inPlace(v.favorites, favorites),
  favoritesAsk: QUIET,
});

/** Fresh suggestions. Picked after a star or a play on Home they would leave
 *  that station out and move the others, so those wait for the next opening. */
export function suggestedCame(v: ShelvesView, fresh: Shelves): ShelvesView {
  const base = v.read ? v : opened(v, fresh);
  const waits = base.changed && base.suggested.length > 0;
  return { ...base, suggested: waits ? base.suggested : without(fresh.suggested, base.favorites), answered: true, suggestedAsk: QUIET };
}
