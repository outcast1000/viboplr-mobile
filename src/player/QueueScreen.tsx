import { useRef, useState } from "react";
import { formatDuration } from "../library/api";
import type { QueueEntry } from "../queue/types";
import { EntryArt } from "./StationArt";
import { useMenus } from "../library/menus";
import { useSongMenu } from "../liveRadio/RadioPage";
import { longPress } from "../ui/menu";
import { usePlayback } from "./PlayerContext";
import { DragHandle, useRowDrag, type RowDrag } from "../ui/rowDrag";

/** The queue: tap plays an entry, the handle drags it, a swipe sideways removes it, a long press opens
 *  the song's sheet (a station's: the song it is playing, when it names one). */
export function QueueScreen() {
  const p = usePlayback();
  const menus = useMenus();
  const songMenu = useSongMenu();
  const entries = p.queue.entries;
  const drag = useRowDrag(entries.length, (from, to) => void p.move(from, to), { dropOnCancel: true });

  const menuOf = (e: QueueEntry, current: boolean): ((el: Element) => void) | undefined => {
    if (!e.live) {
      const { trackId, title, artist, album, durationSecs } = e;
      return (el) => void menus.track({ trackId, title, artist, album, durationSecs }, el, { locate: true });
    }
    const song = current ? p.onAir?.song : null;
    return song ? () => void songMenu({ title: song.title, artist: song.artist ?? "" }) : undefined;
  };

  if (entries.length === 0) {
    return (
      <section>
        <h2>Queue</h2>
        <p className="hint">The queue is empty. Play an album to fill it.</p>
      </section>
    );
  }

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
            drag={drag}
            onPlay={() => void p.playAt(e.key)}
            onRemove={() => void p.remove([e.key])}
            onMenu={menuOf(e, i === p.currentIndex)}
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
  drag: RowDrag;
  onPlay: () => void;
  onRemove: () => void;
  /** Opens the row's sheet; absent when it has none. */
  onMenu?: (pressed: Element) => void;
}) {
  const { entry, index, current, drag } = props;
  const offset = drag.offsetOf(index);
  const dragging = drag.from === index;
  const row = useRef<HTMLLIElement>(null);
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
        {...longPress((el) => {
          if (swipe.current?.horizontal) return;
          // The finger is still down under the sheet: moving it now is no swipe.
          swipe.current = null;
          props.onMenu?.(el);
        })}
      >
        <EntryArt entry={entry} px={128} className="row-art" />
        <span className="queue-text">
          <span className="row-title">{entry.title}</span>
          <span className="hint">{entry.live ? "Live radio" : (entry.artist ?? "")}</span>
        </span>
        <span className="hint">{current ? "Playing" : formatDuration(entry.durationSecs)}</span>
      </button>
      <DragHandle label={`Move ${entry.title}`} drag={drag} index={index} rowHeight={() => row.current?.offsetHeight ?? 56} />
    </li>
  );
}
