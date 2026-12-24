import { describe, expect, it, vi } from "vitest";
import { ago, continuePlan, continueSubtitle, formatClock, isSession, pickSession, type ContinuitySession, type EntryMatch } from "../home/continue";
import { events } from "../plugins/events";

function session(over: Partial<ContinuitySession> = {}): ContinuitySession {
  return {
    deviceId: "mac",
    deviceName: "Vibo on Mac",
    state: "paused",
    positionSecs: 133.4,
    index: 1,
    queueIndex: 41,
    queueLength: 1240,
    updatedAt: 1000,
    servers: [],
    entries: [0, 1, 2, 3].map((i) => ({ title: `Song ${i}`, artistName: "Artist", albumName: null, durationSecs: 200 })),
    ...over,
  };
}

const m = (...ids: (number | null)[]): EntryMatch[] => ids.map((id) => ({ trackId: id, by: id == null ? null : "name" }));

describe("Continue from another device", () => {
  it("plays what matched in order, from the song the other device was on, where it paused", () => {
    const plan = continuePlan(session(), m(10, 11, null, 13))!;
    expect(plan.ids).toEqual([10, 11, 13]);
    expect(plan.startIndex).toBe(1);
    expect(plan.startMs).toBe(133400);
    expect(plan.sameSong).toBe(true);
    expect([plan.available, plan.total]).toEqual([3, 4]);
  });

  it("a session left playing starts that song from the top", () => {
    expect(continuePlan(session({ state: "playing" }), m(10, 11, 12, 13))!.startMs).toBe(0);
  });

  it("when that song isn't here, starts on the next one that is, from the top; else the last one before it", () => {
    const next = continuePlan(session(), m(10, null, 12, 13))!;
    expect([next.startIndex, next.startTrackId, next.startMs, next.sameSong]).toEqual([1, 12, 0, false]);
    const before = continuePlan(session(), m(10, null, null, null))!;
    expect([before.startIndex, before.startTrackId]).toEqual([0, 10]);
  });

  it("nothing matched is no plan", () => {
    expect(continuePlan(session(), m(null, null, null, null))).toBeNull();
  });

  it("the newest well-formed session is offered; a malformed answer is ignored", () => {
    const older = session({ deviceId: "a", updatedAt: 10 });
    const newer = session({ deviceId: "b", updatedAt: 20 });
    expect(pickSession([older, null, { nope: true }, newer])?.deviceId).toBe("b");
    expect(isSession(session({ index: 4 }))).toBe(false);
    expect(isSession(session({ entries: [] }))).toBe(false);
    expect(pickSession([])).toBeNull();
  });

  it("says where it stopped, how much is here and when", () => {
    const s = session();
    expect(continueSubtitle(s, continuePlan(s, m(10, 11, null, 13)), 1300)).toBe("Paused at 2:13 · 3 of 4 songs on your servers · 5 min ago");
    expect(continueSubtitle(s, continuePlan(s, m(10, 11, 12, 13)), 1010)).toBe("Paused at 2:13 · 4 songs · just now");
    expect(continueSubtitle(s, continuePlan(s, m(10, null, 12, 13)), 1010)).toBe("That song isn’t on your servers · 3 of 4 songs on your servers · just now");
    expect(continueSubtitle(s, null, 1000 + 7300)).toBe("None of these songs are on your servers · 2 h ago");
  });

  it("formats clocks and ages", () => {
    expect([formatClock(133.9), formatClock(3723), formatClock(-1)]).toEqual(["2:13", "1:02:03", "0:00"]);
    expect([ago(5), ago(300), ago(7300)]).toEqual(["just now", "5 min ago", "2 h ago"]);
  });

  it("asks every plugin that offers a session, keeps what came back, and doesn't wait forever", async () => {
    const offA = events.setContinuityFetcher("a", () => session({ deviceId: "a" }));
    const offB = events.setContinuityFetcher("b", () => new Promise(() => {})); // never answers
    const offC = events.setContinuityFetcher("c", () => {
      throw new Error("boom");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const got = await events.continuitySessions(20);
    expect(got.answered).toBe(true);
    expect(got.sessions.map((s) => (s as ContinuitySession).deviceId)).toEqual(["a"]);
    offA();
    // Only failures and silence: nobody answered, so a kept session stands.
    expect(await events.continuitySessions(20)).toEqual({ answered: false, sessions: [] });
    offB();
    offC();
    expect(await events.continuitySessions(20)).toEqual({ answered: false, sessions: [] });
    // An answer of none is an answer: the kept session goes.
    const offD = events.setContinuityFetcher("d", () => null);
    expect(await events.continuitySessions(20)).toEqual({ answered: true, sessions: [] });
    offD();
    log.mockRestore();
  });
});
