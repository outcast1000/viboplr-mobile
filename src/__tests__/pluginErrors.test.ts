import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPluginErrors, describe as describeError, KEEP_PER_PLUGIN, onPluginErrors, pluginErrors, recordPluginError } from "../plugins/pluginErrors";
import { linesToShow, retryDelay, RETRY_MS } from "../info/NowPlayingLines";

describe("plugin errors", () => {
  afterEach(() => clearPluginErrors());

  it("keeps each plugin's errors, newest first, and logs them", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    recordPluginError("lastfm", 'Now Playing line "Plays"', new Error("Invalid API key"), 1);
    recordPluginError("lastfm", "lookup artist_bio", "timeout", 2);
    expect(pluginErrors("lastfm")).toEqual([
      { at: 2, what: "lookup artist_bio", message: "timeout" },
      { at: 1, what: 'Now Playing line "Plays"', message: "Invalid API key" },
    ]);
    expect(pluginErrors("community")).toEqual([]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it("keeps only the latest few", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (let i = 0; i < KEEP_PER_PLUGIN + 5; i++) recordPluginError("p", "x", `e${i}`, i);
    expect(pluginErrors("p")).toHaveLength(KEEP_PER_PLUGIN);
    expect(pluginErrors("p")[0].message).toBe(`e${KEEP_PER_PLUGIN + 4}`);
    log.mockRestore();
  });

  it("turns any error into text without throwing", () => {
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError({ code: 7 })).toBe('{"code":7}');
    expect(describeError(circular)).toBe("[object Object]");
    expect(describeError(10n)).toBe("10");
    expect(describeError(undefined)).toBe("undefined");
  });

  it("tells listeners", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fn = vi.fn();
    const off = onPluginErrors(fn);
    recordPluginError("p", "x", "y");
    off();
    recordPluginError("p", "x", "y");
    expect(fn).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});

const abc = ["a", "b", "c"].map((key) => ({ key, pluginId: key === "c" ? "q" : "p" }));

describe("Now Playing lines on failure", () => {
  it("retries a few times, further apart, then stops", () => {
    expect([1, 2, 3].map(retryDelay)).toEqual(RETRY_MS);
    expect(retryDelay(4)).toBeNull();
  });

  it("shows the answers, and leaves a failed line out without an error", () => {
    const shown = linesToShow(abc, { a: { text: "1.2M plays" }, b: { failed: true } }, false);
    expect(shown).toEqual([{ kind: "text", text: "1.2M plays" }]);
  });

  it("says offline once, not once per line", () => {
    const shown = linesToShow(abc, { a: { text: "1.2M plays" }, b: { failed: true } }, true);
    expect(shown).toEqual([{ kind: "text", text: "1.2M plays" }, { kind: "offline" }]);
  });

  it("says nothing about being offline when every line has its answer", () => {
    expect(linesToShow([{ key: "a", pluginId: "p" }], { a: { text: "x" } }, true)).toEqual([{ kind: "text", text: "x" }]);
  });

  it("an expired sign-in shows one prompt in place of all that plugin's lines", () => {
    const shown = linesToShow(abc, { a: { text: "1.2M plays" }, c: { text: "liked by 3" } }, false, { p: "Last.fm" });
    expect(shown).toEqual([{ kind: "signIn", pluginId: "p", label: "Last.fm" }, { kind: "text", text: "liked by 3" }]);
  });

  it("an expired plugin's missing lines don't count as offline", () => {
    expect(linesToShow(abc, { c: { text: "x" } }, true, { p: "Last.fm" })).toEqual([
      { kind: "signIn", pluginId: "p", label: "Last.fm" },
      { kind: "text", text: "x" },
    ]);
  });
});
