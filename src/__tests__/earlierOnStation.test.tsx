import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../player/PlayerContext", () => ({ usePlayback: () => ({ showNotice: () => {} }) }));
vi.mock("../liveRadio/hooks", () => ({ onHeard: () => () => {}, onRadioChanges: () => () => {} }));
vi.mock("../liveRadio/RadioPage", () => ({ usePlaySong: () => () => {}, useSongMenu: () => () => {} }));

import type { Earlier, EarlierSong } from "../liveRadio/api";
import { EarlierView } from "../liveRadio/EarlierOnStation";

const song = (n: number, since: boolean): EarlierSong => ({ artist: `Artist ${n}`, title: `Song ${n}`, at: Date.now() - n * 60000, since, like: 0, inLibrary: n === 1 });
const earlier = (songs: EarlierSong[], over: Partial<Earlier> = {}): Earlier => ({ songs, tunedIn: Date.now() - 150000, service: "followed", error: null, ...over });
const draw = (e: Earlier | null, error: string | null = null) =>
  renderToStaticMarkup(<EarlierView earlier={e} error={error} trying={false} onRetry={() => {}} onSeeAll={() => {}} />);
const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;

describe("Earlier on this station (#31)", () => {
  it("has the same rows and lines whatever is in it, so nothing below moves (#9)", () => {
    const states = [
      draw(null),
      draw(null, "Couldn't read the earlier songs."),
      draw(earlier([])),
      draw(earlier([song(1, true)], { service: "not-followed" })),
      draw(earlier([song(1, true), song(2, true), song(3, false)], { service: "failed", error: "Couldn't reach the radio service." })),
      draw(earlier([1, 2, 3, 4, 5].map((n) => song(n, true)))),
      draw(earlier([1, 2].map((n) => song(n, false)), { tunedIn: null, service: "not-asked" })),
    ];
    for (const html of states) {
      expect([count(html, /<li class="item-with-action/g), count(html, /<li class="earlier-line/g), count(html, /<p class="earlier-note/g)]).toEqual([5, 1, 1]);
    }
  });

  it("puts the line between the songs heard since tuning in and the fainter ones before", () => {
    const html = draw(earlier([song(1, true), song(2, true), song(3, false)]));
    const at = (s: string) => html.indexOf(s);
    expect(at("Song 2<")).toBeLessThan(at("Tuned in"));
    expect(at("Tuned in")).toBeLessThan(at("Song 3<"));
    expect(count(html, /item-with-action before/g)).toBe(1);
    expect(count(html, /In your library/g)).toBe(1);
  });

  it("offers Try again only when the service, or the read, failed", () => {
    expect(draw(earlier([], { service: "failed", error: "The radio service is busy." }))).toMatch(/The radio service is busy\..*Try again/);
    expect(draw(null, "Couldn't read the earlier songs.")).toContain("Try again");
    expect(draw(earlier([], { service: "not-listed" }))).not.toContain("Try again");
  });
});
