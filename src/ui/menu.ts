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

/** Props that open a menu on a long press (the webview's `contextmenu`, which
 *  Android fires for a long press) without the browser's own callout. */
export function longPress(open: () => void) {
  return {
    onContextMenu: (e: { preventDefault: () => void }) => {
      e.preventDefault();
      open();
    },
  };
}
