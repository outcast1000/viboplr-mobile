// Rows reordered by dragging a handle (the queue, the radio's favorites): the
// held row follows the finger, the ones it passes make room, and letting go
// says where it landed. Rows are taken to be as high as the held one.

import { useRef, useState } from "react";

/** Where a held row is: its index, how far it has been dragged, its height. */
interface Held {
  from: number;
  dy: number;
  height: number;
}

/** Index a row dragged `dy` px from `from` lands at. */
export function dropIndex(from: number, dy: number, height: number, length: number): number {
  return Math.max(0, Math.min(length - 1, from + Math.round(dy / height)));
}

/** `list` with the row at `from` moved to `to`. */
export function movedRow<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export interface RowDrag {
  /** The held row's index, or null when none is held. */
  from: number | null;
  /** How far row `i` is drawn from its place. */
  offsetOf: (i: number) => number;
  start: (i: number, height: number) => void;
  move: (dy: number) => void;
  end: () => void;
  /** Android took the touch over (its back gesture, a call). */
  cancel: () => void;
}

/** Dragging over `length` rows; `onMove` when one is let go in another place.
 *  A drag Android cancels puts the row back, or with `dropOnCancel` leaves it
 *  where it was dragged to. */
export function useRowDrag(length: number, onMove: (from: number, to: number) => void, { dropOnCancel = false } = {}): RowDrag {
  const [held, draw] = useState<Held | null>(null);
  // The same, at once: a fast drag is let go before its last moves are drawn.
  const now = useRef<Held | null>(null);
  const setHeld = (h: Held | null) => {
    now.current = h;
    draw(h);
  };
  const target = held ? dropIndex(held.from, held.dy, held.height, length) : -1;
  const end = () => {
    const h = now.current;
    setHeld(null);
    if (!h) return;
    const to = dropIndex(h.from, h.dy, h.height, length);
    if (to !== h.from) onMove(h.from, to);
  };
  return {
    from: held?.from ?? null,
    offsetOf: (i) => {
      if (!held) return 0;
      if (i === held.from) return held.dy;
      if (held.from < i && i <= target) return -held.height;
      if (target <= i && i < held.from) return held.height;
      return 0;
    },
    start: (from, height) => setHeld({ from, dy: 0, height }),
    move: (dy) => now.current && setHeld({ ...now.current, dy }),
    end,
    cancel: dropOnCancel ? end : () => setHeld(null),
  };
}

/** The ≡ that drags row `index`. */
export function DragHandle({ label, drag, index, rowHeight }: { label: string; drag: RowDrag; index: number; rowHeight: () => number }) {
  const startY = useRef(0);
  return (
    <span
      className="handle"
      role="button"
      aria-label={label}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        startY.current = e.clientY;
        drag.start(index, rowHeight());
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) drag.move(e.clientY - startY.current);
      }}
      onPointerUp={(e) => {
        // Where the finger is now, which the last move may not have reached.
        drag.move(e.clientY - startY.current);
        drag.end();
      }}
      onPointerCancel={drag.cancel}
    >
      ≡
    </span>
  );
}
