import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PlaybackFreeze } from "../player/PlayerContext";

interface PageState {
  /** The page is on screen; false while another covers it. */
  active: boolean;
  /** How many times the page was uncovered (back from the one over it). */
  returns: number;
}

const PageContext = createContext<PageState>({ active: true, returns: 0 });

/** One page of the stack. A covered page stays mounted, only hidden, so going
 *  back shows it as it was left: the same pictures, results and shelves,
 *  nothing loaded again. */
export function PageFrame({ active, children }: { active: boolean; children: ReactNode }) {
  const [returns, setReturns] = useState(0);
  const was = useRef(active);
  useEffect(() => {
    if (active && !was.current) setReturns((n) => n + 1);
    was.current = active;
  }, [active]);
  const state = useMemo(() => ({ active, returns }), [active, returns]);
  return (
    <PageContext.Provider value={state}>
      <PlaybackFreeze frozen={!active}>
        <div className="page" hidden={!active}>
          {children}
        </div>
      </PlaybackFreeze>
    </PageContext.Provider>
  );
}

export const usePageActive = (): boolean => useContext(PageContext).active;

/** A dependency for what a page reads again, quietly, when it is uncovered. */
export const usePageReturns = (): number => useContext(PageContext).returns;
