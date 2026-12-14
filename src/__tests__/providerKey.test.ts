// Copied from ViboPLR src/__tests__/providerKey.test.ts @ b0749ef0; the "merged bundled plugins" block is cut
// (desktop-only migration of its bundled plugins).
import { describe, expect, it } from "vitest";
import { handlerKey, matchesProviderRef, parseProviderKey, providerKey, providerNames } from "../utils/providerKey";

describe("provider keys", () => {
  it("a plugin with one provider keeps its bare id", () => {
    expect(providerKey("lastfm")).toBe("lastfm");
    expect(providerKey("lastfm", null)).toBe("lastfm");
    expect(parseProviderKey("lastfm")).toEqual({ pluginId: "lastfm", provider: null });
  });

  it("a declared provider is keyed under its plugin and parses back", () => {
    expect(providerKey("artwork", "deezer")).toBe("artwork/deezer");
    expect(parseProviderKey("artwork/deezer")).toEqual({ pluginId: "artwork", provider: "deezer" });
  });

  it("core rows are not mistaken for a plugin's provider", () => {
    expect(parseProviderKey("core:local-lyrics")).toEqual({ pluginId: "core:local-lyrics", provider: null });
  });

  it("handler keys keep two providers of one entity apart", () => {
    expect(handlerKey("album", "deezer")).not.toBe(handlerKey("album", "itunes"));
    expect(handlerKey("album")).toBe("album");
  });

  it("a pin may name the key, the plugin, or the old bare provider id", () => {
    expect(matchesProviderRef("artwork/deezer", "artwork/deezer")).toBe(true);
    expect(matchesProviderRef("artwork/deezer", "artwork")).toBe(true);
    expect(matchesProviderRef("artwork/deezer", "deezer")).toBe(true);
    expect(matchesProviderRef("artwork/deezer", "itunes")).toBe(false);
    expect(matchesProviderRef("lastfm", "lastfm")).toBe(true);
    expect(matchesProviderRef("lastfm", "genius")).toBe(false);
  });

  it("names a provider row by its provider, and a plugin by the plugin", () => {
    const names = providerNames([
      {
        id: "artwork",
        manifest: { name: "Artwork", contributes: { providers: [{ id: "deezer", name: "Deezer" }] } },
      },
      { id: "lastfm", manifest: { name: "Last.fm" } },
    ]);
    expect(names.get("artwork/deezer")).toBe("Deezer");
    expect(names.get("artwork")).toBe("Artwork");
    expect(names.get("lastfm")).toBe("Last.fm");
  });
});
