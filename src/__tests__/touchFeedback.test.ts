import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { MENU_WAIT_MS, waitOn } from "../ui/menu";
import { PRESSABLE, pressableFrom, rippleRadius } from "../ui/ripple";

/** An element stand-in that records the attributes set and removed. */
function anchor() {
  const attrs = new Set<string>();
  return { attrs, setAttribute: (n: string) => void attrs.add(n), removeAttribute: (n: string) => void attrs.delete(n) };
}

describe("waitOn: a spinner on the pressed item while a menu gathers (#9)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("draws nothing for reads under 500 ms", async () => {
    const a = anchor();
    const p = waitOn(a, () => new Promise<number>((r) => setTimeout(() => r(7), MENU_WAIT_MS - 1)));
    await vi.advanceTimersByTimeAsync(MENU_WAIT_MS - 1);
    await expect(p).resolves.toBe(7);
    expect(a.attrs.has("data-menu-wait")).toBe(false);
  });

  it("shows the spinner past 500 ms and takes it away when the reads end", async () => {
    const a = anchor();
    const p = waitOn(a, () => new Promise<string>((r) => setTimeout(() => r("done"), 2000)));
    await vi.advanceTimersByTimeAsync(MENU_WAIT_MS);
    expect(a.attrs.has("data-menu-wait")).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    await expect(p).resolves.toBe("done");
    expect(a.attrs.has("data-menu-wait")).toBe(false);
  });

  it("takes the spinner away when the reads fail, and passes the failure on", async () => {
    const a = anchor();
    const p = waitOn(a, () => new Promise((_, reject) => setTimeout(() => reject(new Error("offline")), 900)));
    const settled = expect(p).rejects.toThrow("offline");
    await vi.advanceTimersByTimeAsync(900);
    await settled;
    expect(a.attrs.has("data-menu-wait")).toBe(false);
  });

  it("just waits without an anchor", async () => {
    await expect(waitOn(null, async () => 1)).resolves.toBe(1);
  });
});

describe("ripple", () => {
  it("covers the whole box from wherever the finger is", () => {
    expect(rippleRadius(100, 40, 0, 0)).toBe(Math.ceil(Math.hypot(100, 40)));
    expect(rippleRadius(100, 40, 50, 20)).toBe(Math.ceil(Math.hypot(50, 20)));
    expect(rippleRadius(100, 40, 90, 10)).toBe(Math.ceil(Math.hypot(90, 30)));
  });

  /** A stand-in element: what `closest(PRESSABLE)` finds, and its state. */
  function target(found: { disabled?: boolean; ariaDisabled?: boolean; noRipple?: boolean } | null) {
    const el = found && {
      matches: (sel: string) => sel === ":disabled" && !!found.disabled,
      getAttribute: (name: string) => (name === "aria-disabled" && found.ariaDisabled ? "true" : null),
      classList: { contains: (c: string) => c === "no-ripple" && !!found.noRipple },
    };
    return {
      closest: (sel: string) => {
        expect(sel).toBe(PRESSABLE);
        return el as unknown as Element | null;
      },
    };
  }

  it("ripples on an enabled pressable only", () => {
    expect(pressableFrom(target({}))).not.toBeNull();
    expect(pressableFrom(target(null))).toBeNull();
    expect(pressableFrom(target({ disabled: true }))).toBeNull();
    expect(pressableFrom(target({ ariaDisabled: true }))).toBeNull();
    expect(pressableFrom(target({ noRipple: true }))).toBeNull();
    expect(pressableFrom(null)).toBeNull();
  });
});
