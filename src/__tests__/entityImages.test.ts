import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../plugins/host", () => ({ pluginsStarted: () => Promise.resolve() }));

import { readProviderAnswer } from "../art/entityImages";
import { events } from "../plugins/events";

describe("readProviderAnswer", () => {
  it("takes a url, with the headers the provider asks for", () => {
    expect(readProviderAnswer({ status: "ok", url: "https://x/a.jpg", headers: { "User-Agent": "V" } })).toEqual({
      kind: "image",
      url: "https://x/a.jpg",
      headers: { "User-Agent": "V" },
    });
  });
  it("takes data", () => {
    expect(readProviderAnswer({ status: "ok", data: "aGk=" })).toEqual({ kind: "image", data: "aGk=" });
  });
  it("tells nothing found from a failure", () => {
    expect(readProviderAnswer({ status: "not_found" })).toEqual({ kind: "none" });
    expect(readProviderAnswer({ status: "error", message: "429" })).toEqual({ kind: "error", message: "429" });
    expect(readProviderAnswer({ status: "ok" }).kind).toBe("error");
    expect(readProviderAnswer(undefined).kind).toBe("error");
  });
});

describe("events.imageFetchers", () => {
  it("lists a kind's providers in the order they registered, and forgets removed ones", () => {
    const a = () => null;
    const b = () => null;
    const c = () => null;
    events.addImageFetcher("artwork", "artist", "audiodb", a);
    events.addImageFetcher("artwork", "album", "itunes", b);
    const stop = events.addImageFetcher("artwork", "artist", "deezer", c);
    expect(events.imageFetchers("artist").map((p) => p.provider)).toEqual(["audiodb", "deezer"]);
    expect(events.imageFetchers("album").map((p) => p.provider)).toEqual(["itunes"]);
    stop();
    expect(events.imageFetchers("artist").map((p) => p.provider)).toEqual(["audiodb"]);
    events.drop("artwork");
    expect(events.imageFetchers("artist")).toEqual([]);
  });
});
