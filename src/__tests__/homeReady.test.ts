import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { homeReady } from "../home/Home";

describe("Home draws once its top is known (#9)", () => {
  it("waits for the kept plugin answers and the totals", () => {
    expect(homeReady(false, { data: [{ total: 10 }], error: null })).toBe(false);
    expect(homeReady(true, { data: null, error: null })).toBe(false);
  });
  it("draws with the totals in, or failed; library shelves hold their own place", () => {
    expect(homeReady(true, { data: [{ total: 10 }], error: null })).toBe(true);
    expect(homeReady(true, { data: null, error: "boom" })).toBe(true);
  });
});
