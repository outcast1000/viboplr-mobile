// Touch feedback as Android draws it (#9): a ripple that grows from where the
// finger is, on anything pressable, in place of a web page's hover and
// darkening. One listener on the document serves the whole app, so no
// component has to opt in; it only draws, never handles the press itself
// (no preventDefault, no stopPropagation), so a click goes where it would.
// Off with reduced motion, where the stylesheet's darkening stays instead.

/** What gets a ripple: buttons, list rows, tiles, chips and tabs. A ripple
 *  drawn in the native sheet is Android's own. */
export const PRESSABLE = 'button, .item, .tile, .chip, .seg, [role="button"], a[href]';

/** Android's tap timeout: a finger that starts a scroll within it draws no
 *  ripple, so scrolling a list doesn't flash its rows. */
export const RIPPLE_DELAY_MS = 80;
/** How long the ripple takes to fade once the finger lifts. */
const FADE_MS = 250;

/** The pressable element a touch on `target` lands on, or null for one that
 *  is disabled, opted out (`.no-ripple`) or not pressable. Pure over the DOM's
 *  `closest`, so it is tested with stand-ins. */
export function pressableFrom(target: { closest(sel: string): Element | null } | null): Element | null {
  const el = target?.closest(PRESSABLE) ?? null;
  if (!el) return null;
  if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true" || el.classList.contains("no-ripple")) return null;
  return el;
}

/** The ripple's radius for a touch at (x, y) in a w × h box: the distance to
 *  the farthest corner, so the circle ends up covering the whole box. Pure — tested. */
export function rippleRadius(w: number, h: number, x: number, y: number): number {
  const dx = Math.max(x, w - x);
  const dy = Math.max(y, h - y);
  return Math.ceil(Math.hypot(dx, dy));
}

/** Gives a static `el` a positioned box (inline `position: relative`), so
 *  an overlay with `inset: 0` covers it and nothing else. Shared with the
 *  menu spinner (`waitOn`). */
export function positionForOverlay(el: Element, view: (Window & typeof globalThis) | null = el.ownerDocument?.defaultView ?? null) {
  if (view && el instanceof view.HTMLElement && view.getComputedStyle(el).position === "static") el.style.position = "relative";
}

/** Starts drawing ripples on `doc`; the returned function stops it. Called
 *  once, when the app starts. */
export function installRipple(doc: Document = document): () => void {
  const view = doc.defaultView;
  const reduced = view?.matchMedia?.("(prefers-reduced-motion: reduce)");

  let pending: { host: Element; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  let shown: HTMLElement | null = null;

  function draw(host: Element, clientX: number, clientY: number): HTMLElement {
    const box = host.getBoundingClientRect();
    const x = clientX - box.left;
    const y = clientY - box.top;
    const r = rippleRadius(box.width, box.height, x, y);
    // The circle sits in a clip of the host's size and corners, so the host
    // itself only needs a positioned box; its own overflow is never touched.
    // Set inline, not as a class: React rewrites a className it owns when the
    // press changes it ("seg" to "seg on"), and the clip would then cover the page.
    positionForOverlay(host, view);
    const clip = doc.createElement("span");
    clip.className = "ripple-clip";
    clip.setAttribute("aria-hidden", "true");
    const dot = doc.createElement("span");
    dot.className = "ripple";
    dot.style.width = dot.style.height = `${r * 2}px`;
    dot.style.left = `${x - r}px`;
    dot.style.top = `${y - r}px`;
    clip.appendChild(dot);
    host.appendChild(clip);
    return clip;
  }

  function release() {
    const clip = shown;
    shown = null;
    if (!clip) return;
    clip.classList.add("out");
    setTimeout(() => clip.remove(), FADE_MS);
  }

  function cancelPending() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }

  const onDown = (e: PointerEvent) => {
    if (reduced?.matches) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const host = pressableFrom(e.target as Element | null);
    if (!host) return;
    cancelPending();
    release();
    const p = {
      host,
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        if (pending !== p) return;
        pending = null;
        shown = draw(p.host, p.x, p.y);
      }, RIPPLE_DELAY_MS),
    };
    pending = p;
  };
  // A quick tap lifts before the delay: it still gets its ripple, briefly.
  const onUp = () => {
    if (pending) {
      const p = pending;
      cancelPending();
      shown = draw(p.host, p.x, p.y);
      // Let the grow start before the fade.
      setTimeout(release, 100);
      return;
    }
    release();
  };
  // A scroll (or the system taking the touch) is no press: no ripple, or
  // the one shown fades.
  const onCancel = () => {
    cancelPending();
    release();
  };

  // A long press opens the native sheet, which takes the touch: the webview
  // may never see the finger lift, so the ripple fades as the sheet opens.
  const onLongPress = () => onCancel();

  doc.addEventListener("pointerdown", onDown, { passive: true, capture: true });
  doc.addEventListener("pointerup", onUp, { passive: true, capture: true });
  doc.addEventListener("pointercancel", onCancel, { passive: true, capture: true });
  doc.addEventListener("contextmenu", onLongPress, { passive: true, capture: true });
  view?.addEventListener("blur", onCancel);
  return () => {
    doc.removeEventListener("pointerdown", onDown, { capture: true });
    doc.removeEventListener("pointerup", onUp, { capture: true });
    doc.removeEventListener("pointercancel", onCancel, { capture: true });
    doc.removeEventListener("contextmenu", onLongPress, { capture: true });
    view?.removeEventListener("blur", onCancel);
    cancelPending();
    release();
  };
}
