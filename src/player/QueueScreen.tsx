import { useRef, useState } from "react";
import { formatDuration } from "../library/api";
import type { QueueEntry } from "../queue/types";
import { EntryArt } from "./StationArt";
import { usePlayback } from "./PlayerContext";

/** Where a held row is: its index, how far it has been dragged, its height. */
interface Drag {
  from: number;
  dy: number;
  height: number;
}

/** Index a row dragged `dy` px from `from` lands at. */
export function dropIndex(from: number, dy: number, height: number, length: number): number {
  return Math.max(0, Math.min(length - 1, from + Math.round(dy / height)));
}

/** The queue: tap plays an entry, the handle drags it, a swipe sideways removes it. */
export function QueueScreen() {
  const p = usePlayback();
  const [drag, setDrag] = useState<Drag | null>(null);
  const entries = p.queue.entries;

  if (entries.length === 0) {
    return (
      <section>
        <h2>Queue</h2>
        <p className="hint">The queue is empty. Play an album to fill it.</p>
      </section>
    );
  }

  const target = drag ? dropIndex(drag.from, drag.dy, drag.height, entries.length) : -1;
  const offsetOf = (i: number): number => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (drag.from < i && i <= target) return -drag.height;
    if (target <= i && i < drag.from) return drag.height;
    return 0;
  };

  return (
    <section>
      <h2>Queue</h2>
      <p className="hint">
        {entries.length} tracks · drag ≡ to reorder, swipe a track sideways to remove it
      </p>
      <ul className="rows queue">
        {entries.map((e, i) => (
          <QueueRow
            key={e.key}
            entry={e}
            index={i}
            current={i === p.currentIndex}
            offset={offsetOf(i)}
            dragging={drag?.from === i}
            onPlay={() => void p.playAt(e.key)}
            onRemove={() => void p.remove([e.key])}
            onDragStart={(height) => setDrag({ from: i, dy: 0, height })}
            onDragMove={(dy) => setDrag((d) => (d ? { ...d, dy } : d))}
            onDragEnd={() => {
              setDrag(null);
              if (target >= 0 && target !== i) void p.move(i, target);
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function QueueRow(props: {
  entry: QueueEntry;
  index: number;
  current: boolean;
  offset: number;
  dragging: boolean;
  onPlay: () => void;
  onRemove: () => void;
  onDragStart: (height: number) => void;
  onDragMove: (dy: number) => void;
  onDragEnd: () => void;
}) {
  const { entry, current, offset, dragging } = props;
  const row = useRef<HTMLLIElement>(null);
  const handleStart = useRef(0);
  const swipe = useRef<{ x: number; y: number; dx: number; horizontal: boolean | null } | null>(null);
  const [dx, setDx] = useState(0);
  const swiped = useRef(false);

  return (
    <li
      ref={row}
      className={["queue-row", current ? "current" : "", dragging ? "dragging" : ""].join(" ")}
      style={{ transform: `translate(${dx}px, ${offset}px)`, transition: dx !== 0 ? "none" : undefined, opacity: Math.abs(dx) > 0 ? 1 - Math.min(0.7, Math.abs(dx) / 300) : 1 }}
    >
      <button
        className="row queue-main"
        onPointerDown={(e) => (swipe.current = { x: e.clientX, y: e.clientY, dx: 0, horizontal: null })}
        onPointerMove={(e) => {
          const s = swipe.current;
          if (!s) return;
          const mx = e.clientX - s.x;
          const my = e.clientY - s.y;
          if (s.horizontal === null && Math.hypot(mx, my) > 10) {
            s.horizontal = Math.abs(mx) > Math.abs(my);
            if (s.horizontal) e.currentTarget.setPointerCapture(e.pointerId);
          }
          if (s.horizontal) {
            s.dx = mx;
            setDx(mx);
          }
        }}
        onPointerUp={() => {
          const s = swipe.current;
          swipe.current = null;
          if (s?.horizontal) {
            swiped.current = true;
            const width = row.current?.offsetWidth ?? 360;
            setDx(0);
            if (Math.abs(s.dx) > width * 0.35) props.onRemove();
          }
        }}
        onPointerCancel={() => {
          swipe.current = null;
          setDx(0);
        }}
        onClick={() => {
          // A swipe isn't a tap.
          if (swiped.current) swiped.current = false;
          else props.onPlay();
        }}
      >
        <EntryArt entry={entry} px={128} className="row-art" />
        <span className="queue-text">
          <span className="row-title">{entry.title}</span>
          <span className="hint">{entry.live ? "Live radio" : (entry.artist ?? "")}</span>
        </span>
        <span className="hint">{current ? "Playing" : formatDuration(entry.durationSecs)}</span>
      </button>
      <span
        className="handle"
        role="button"
        aria-label={`Move ${entry.title}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          handleStart.current = e.clientY;
          props.onDragStart(row.current?.offsetHeight ?? 56);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) props.onDragMove(e.clientY - handleStart.current);
        }}
        onPointerUp={props.onDragEnd}
        onPointerCancel={props.onDragEnd}
      >
        ≡
      </span>
    </li>
  );
}
