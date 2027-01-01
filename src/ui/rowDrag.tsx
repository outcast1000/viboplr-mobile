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
}

/** Dragging over `length` rows; `onMove` when one is let go in another place. */
export function useRowDrag(length: number, onMove: (from: number, to: number) => void): RowDrag {
  const [held, setHeld] = useState<Held | null>(null);
  const target = held ? dropIndex(held.from, held.dy, held.height, length) : -1;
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
    move: (dy) => setHeld((h) => (h ? { ...h, dy } : h)),
    end: () => {
      setHeld(null);
      if (held && target >= 0 && target !== held.from) onMove(held.from, target);
    },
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
      onPointerUp={drag.end}
      onPointerCancel={drag.end}
    >
      ≡
    </span>
  );
}
