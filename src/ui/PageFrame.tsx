import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PlaybackFreeze } from "../player/PlayerContext";

interface PageState {
  /** The page is on screen; false while another covers it. */
  active: boolean;
  /** How many times the page was uncovered (back from the one over it). */
  returns: number;
}

const PageContext = createContext<PageState>({ active: true, returns: 0 });

/** How a page comes on screen when pushed: sliding in from the right, rising
 *  from the bottom (Now Playing), or not at all (Home, the first screen). */
export type PageEnter = "push" | "up" | "none";

/** One page of the stack. A covered page stays mounted, only hidden, so going
 *  back shows it as it was left: the same pictures, results and shelves,
 *  nothing loaded again. Pushed, it slides in; uncovered, it fades in, as
 *  Android's screens do (#9). */
export function PageFrame({ active, enter = "push", children }: { active: boolean; enter?: PageEnter; children: ReactNode }) {
  const [returns, setReturns] = useState(0);
  const was = useRef(active);
  // Before paint, so an uncovered page never shows a frame of its push animation.
  useLayoutEffect(() => {
    if (active && !was.current) setReturns((n) => n + 1);
    was.current = active;
  }, [active]);
  const state = useMemo(() => ({ active, returns }), [active, returns]);
  // An animation runs again each time a hidden page is shown, so the class
  // only has to say which one.
  const anim = returns > 0 ? "enter-pop" : enter === "none" ? "" : `enter-${enter}`;
  return (
    <PageContext.Provider value={state}>
      <PlaybackFreeze frozen={!active}>
        <div className={anim ? `page ${anim}` : "page"} hidden={!active}>
          {children}
        </div>
      </PlaybackFreeze>
    </PageContext.Provider>
  );
}

export const usePageActive = (): boolean => useContext(PageContext).active;

/** A dependency for what a page reads again, quietly, when it is uncovered. */
export const usePageReturns = (): number => useContext(PageContext).returns;
