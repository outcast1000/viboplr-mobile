import { describe, expect, it } from "vitest";
import { changedLines, failures, findRun, jobLine } from "../../scripts/lib/watchRelease.mjs";

describe("bump --watch", () => {
  it("finds the run of the pushed tag, at the pushed commit", () => {
    const runs = [
      { headBranch: "v0.4.5", headSha: "bbb", databaseId: 3 },
      { headBranch: "v0.4.5", headSha: "aaa", databaseId: 2 },
      { headBranch: "v0.4.4", headSha: "aaa", databaseId: 1 },
    ];
    expect(findRun(runs, "v0.4.5", "aaa")?.databaseId).toBe(2);
    expect(findRun(runs, "v0.4.6", "aaa")).toBeNull();
  });

  it("names the step a running job is on", () => {
    expect(jobLine({ name: "build", status: "in_progress", steps: [{ name: "Checkout", status: "completed" }, { name: "Build the APK", status: "in_progress" }] }))
      .toBe('… build: running "Build the APK"');
    expect(jobLine({ name: "test", status: "completed", conclusion: "success" })).toBe("✓ test: success");
    expect(jobLine({ name: "publish", status: "queued" })).toBe("· publish: queued");
  });

  it("prints a job only when its line changes", () => {
    const prev = new Map();
    const running = [{ name: "test", status: "in_progress", steps: [] }];
    expect(changedLines(prev, running)).toEqual(["… test: running"]);
    expect(changedLines(prev, running)).toEqual([]);
    expect(changedLines(prev, [{ name: "test", status: "completed", conclusion: "success" }])).toEqual(["✓ test: success"]);
  });

  it("reports the failed jobs and steps, not the skipped ones", () => {
    const jobs = [
      { name: "build", status: "completed", conclusion: "failure", steps: [{ name: "Build the APK", conclusion: "failure" }, { name: "Checkout", conclusion: "success" }] },
      { name: "publish", status: "completed", conclusion: "skipped" },
      { name: "test", status: "completed", conclusion: "success" },
    ];
    expect(failures(jobs)).toEqual(['build ("Build the APK"): failure']);
  });
});
