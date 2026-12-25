import { invoke } from "@tauri-apps/api/core";

export interface MenuItem {
  id: string;
  label: string;
  disabled?: boolean;
}

/** Opens the native bottom sheet (tauri-plugin-vibo-menu) and waits: the
 *  picked item's id, or null when it was dismissed. Never a menu drawn in
 *  the webview (CLAUDE.md, native menus only). */
export function showMenu(title: string, subtitle: string | null, items: MenuItem[]): Promise<string | null> {
  return invoke<string | null>("menu_show", { spec: { title, subtitle, items } });
}

/** How long a menu may gather what it shows before the pressed item gets a
 *  spinner (CLAUDE.md feedback rule: over 500 ms shows feedback). */
export const MENU_WAIT_MS = 500;

/** What `waitOn` marks: an element's class list (an `Element` in the app). */
export interface WaitAnchor {
  classList: { add(c: string): void; remove(c: string): void };
}

/** Marks `anchor` as waiting; the spinner is drawn over it, so a host that
 *  isn't positioned gets `ripple-host` (position: relative), as for a ripple. */
function markWaiting(anchor: WaitAnchor) {
  if (typeof Element !== "undefined" && anchor instanceof Element && getComputedStyle(anchor).position === "static") {
    anchor.classList.add("ripple-host");
  }
  anchor.classList.add("menu-wait");
}

/** Runs what a menu reads before it opens (like and download states, an
 *  album's tracks). Past `MENU_WAIT_MS` the pressed element gets `menu-wait`,
 *  a spinner over it, until the reads end: the sheet then opens complete,
 *  never filling in after it is shown (#9). Without an anchor it only waits. */
export async function waitOn<T>(anchor: WaitAnchor | null | undefined, gather: () => Promise<T>, delayMs = MENU_WAIT_MS): Promise<T> {
  if (!anchor) return gather();
  const timer = setTimeout(() => markWaiting(anchor), delayMs);
  try {
    return await gather();
  } finally {
    clearTimeout(timer);
    anchor.classList.remove("menu-wait");
  }
}

/** Props that open a menu on a long press (the webview's `contextmenu`, which
 *  Android fires for a long press) without the browser's own callout. `open`
 *  gets the pressed element, for `waitOn`'s spinner. */
export function longPress(open: (anchor: HTMLElement) => void) {
  return {
    onContextMenu: (e: { preventDefault: () => void; currentTarget: EventTarget & HTMLElement }) => {
      e.preventDefault();
      open(e.currentTarget);
    },
  };
}
