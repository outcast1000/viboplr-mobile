import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const setInlineVideo = (rect: Rect | null) =>
  invoke("player_inline_video", { rect }).catch((e) => console.error("player_inline_video failed", rect, e));

/** Room on Now Playing for the video's picture. The picture itself is a
 *  native surface the service's player draws on, laid over this box (the
 *  webview can't show that player), so the box tells the core where it is
 *  whenever that changes, and hides the surface when it goes. A tap on the
 *  picture opens it full screen. */
export function InlineVideo({ className }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = "";
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const rect = { left: r.left, top: r.top, width: r.width, height: r.height };
        const key = JSON.stringify(rect);
        if (key === last) return;
        last = key;
        void setInlineVideo(rect);
      });
    };
    measure();
    // The screen may still be settling (fonts, the opening animation).
    const settle = window.setTimeout(measure, 400);
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    resize.observe(document.documentElement);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      resize.disconnect();
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
      void setInlineVideo(null);
    };
  }, []);

  return <div ref={ref} className={`now-video ${className ?? ""}`} aria-label="Video" role="img" />;
}
